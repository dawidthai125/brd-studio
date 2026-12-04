"""Worker bitów BRD Studio (ACE-Step 1.5 XL-turbo na GPU).

Wejście (RunPod serverless albo plik JSON): job_id, caption, bpm, key, duration, candidates,
upload_url (podpisany URL Supabase Storage), callback_url, token (HMAC zadania).
Worker nie zna kluczy bazy: wgrywa plik na podpisany URL i zgłasza wynik tokenem zadania.

Kontrola jakości: kilka seedów -> tempo (krok 0,25 BPM), tonacja (Krumhansl), głos (Demucs),
cisza -> wybór najlepszego -> barwa, -14 LUFS, limiter na końcu (-1 dBTP) -> pomiary pliku końcowego.
"""
import json, math, os, random, re, subprocess, sys, tempfile, time, traceback

import numpy as np
import requests

ACE_ROOT = os.environ.get("ACE_ROOT", "/workspace/ace")
sys.path.insert(0, ACE_ROOT)
MAX_ATTEMPTS = 4
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#"}
MAJ = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MIN = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

_dit = None
_demucs = None


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def models():
    global _dit, _demucs
    if _dit is None:
        from acestep.handler import AceStepHandler
        _dit = AceStepHandler()
        msg, ok = _dit.initialize_service(project_root=ACE_ROOT, config_path="acestep-v15-xl-turbo", device="auto", offload_to_cpu=False)
        if not ok:
            raise RuntimeError("ACE-Step init: " + msg[:300])
    if _demucs is None:
        import torch
        from demucs.pretrained import get_model
        _demucs = get_model("htdemucs").eval()
        if torch.cuda.is_available():
            _demucs.cuda()
    return _dit, _demucs


# ---------- pomiary ----------
def measure_tempo(y, sr):
    import librosa
    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=256)
    fr = sr / 256
    best = (0.0, 0.0)
    for bpm in np.arange(60, 181, 0.25):
        lag = fr * 60 / bpm
        idx = np.arange(0, len(env) - lag * 4, 1)
        a = env[idx.astype(int)]
        s = np.mean(a * env[(idx + lag).astype(int)]) + np.mean(a * env[(idx + 2 * lag).astype(int)])
        best = max(best, (s, bpm))
    return float(best[1])


def measure_key(y, sr):
    import librosa
    c = librosa.feature.chroma_cqt(y=librosa.effects.harmonic(y), sr=sr).mean(axis=1)
    res = []
    for i in range(12):
        res.append((np.corrcoef(np.roll(MAJ, i), c)[0, 1], f"{NAMES[i]} major"))
        res.append((np.corrcoef(np.roll(MIN, i), c)[0, 1], f"{NAMES[i]} minor"))
    res.sort(reverse=True)
    return res[0][1], float(res[0][0] - res[1][0])


def norm_key(k):
    root, mode = k.split()
    return FLAT.get(root, root) + " " + mode


def fold_tempo(measured, ordered):
    """Detektor często łapie połowę albo podwójne tempo: wybieramy oktawę najbliższą zamówionej."""
    return min((measured * f for f in (1, 0.5, 2)), key=lambda v: abs(v - ordered))


def tempo_ok(measured, ordered):
    return abs(fold_tempo(measured, ordered) - ordered) / ordered <= 0.03


def vocal_ratio_db(path):
    """Energia ścieżki wokalu z Demucs względem całości (dB). Bit bez głosu: zwykle poniżej -20 dB."""
    import torch, torchaudio
    from demucs.apply import apply_model
    _, dm = models()
    wav, sr = torchaudio.load(path)
    if sr != dm.samplerate:
        wav = torchaudio.functional.resample(wav, sr, dm.samplerate)
    wav = wav[:, : dm.samplerate * 60]
    if wav.shape[0] == 1:
        wav = wav.repeat(2, 1)
    dev = next(dm.parameters()).device
    with torch.no_grad():
        src = apply_model(dm, wav[None].to(dev), split=True, overlap=0.1, progress=False)[0]
    voc = src[dm.sources.index("vocals")]
    e = lambda x: float((x ** 2).mean()) + 1e-12
    return 10 * math.log10(e(voc) / e(wav.to(dev)))


def analyze(path, ordered_bpm, ordered_key):
    import librosa
    y, sr = librosa.load(path, sr=22050, mono=True)
    bpm = fold_tempo(measure_tempo(y, sr), ordered_bpm)
    key, margin = measure_key(y, sr)
    rms = librosa.feature.rms(y=y, frame_length=sr * 2, hop_length=sr * 2)[0]
    db = 20 * np.log10(rms + 1e-9)
    quiet = int((db < db.max() - 20).sum())
    voc = vocal_ratio_db(path)
    mode_ok = key.split()[1] == ordered_key.split()[1]
    score = (2 if norm_key(key) == norm_key(ordered_key) else 1 if mode_ok else 0) + (1 if tempo_ok(bpm, ordered_bpm) else 0) \
        - (2 if voc > -20 else 0) - min(2, quiet * 0.25)
    passed = mode_ok and tempo_ok(bpm, ordered_bpm) and voc <= -20 and quiet <= 4
    return {"bpm": bpm, "key": key, "key_margin": round(margin, 3), "vocal_db": round(voc, 1), "quiet_2s": quiet, "score": round(score, 2), "passed": passed}


# ---------- obróbka (jak post.py z testów: barwa -> loudnorm -> limiter na końcu) ----------
def rms_db(path, chain):
    af = (chain + "," if chain else "") + "pan=mono|c0=0.5*c0+0.5*c1,astats=metadata=0:measure_perchannel=none:measure_overall=RMS_level"
    out = subprocess.run(["ffmpeg", "-hide_banner", "-i", path, "-af", af, "-f", "null", "-"], capture_output=True, text=True).stderr
    m = re.findall(r"RMS level dB:\s*(-?[\d.]+|-inf)", out)
    return float(m[-1]) if m and m[-1] != "-inf" else -200.0


def ebur128(path):
    out = subprocess.run(["ffmpeg", "-hide_banner", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True).stderr
    f = lambda rx: float(re.findall(rx, out)[-1])
    return {"lufs": f(r"I:\s+(-?[\d.]+) LUFS"), "lra": f(r"LRA:\s+(-?[\d.]+) LU"), "true_peak": f(r"Peak:\s+(-?[\d.]+) dBFS")}


def finish_audio(src, dst):
    tot = rms_db(src, "")
    low = 10 ** ((rms_db(src, "lowpass=f=150,lowpass=f=150") - tot) / 10)
    high = 10 ** ((rms_db(src, "highpass=f=2000,highpass=f=2000") - tot) / 10)
    lc = min(7, max(0, 10 * math.log10(low / 0.5) * 2.5)) if low > 0.5 else 0
    hb = min(9, max(0, 10 * math.log10(0.1 / high) * 1.5)) if 0 < high < 0.1 else 0
    eq = f"lowshelf=f=150:g={-lc:.2f}:t=s:w=1,highshelf=f=2000:g={hb:.2f}:t=s:w=1"
    p1 = subprocess.run(["ffmpeg", "-hide_banner", "-i", src, "-af", eq + ",loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"], capture_output=True, text=True).stderr
    j = json.loads(p1[p1.rindex("{"): p1.rindex("}") + 1])
    ln = (f"loudnorm=I=-14:TP=-1.5:LRA=11:measured_I={j['input_i']}:measured_TP={j['input_tp']}:measured_LRA={j['input_lra']}"
          f":measured_thresh={j['input_thresh']}:offset={j['target_offset']}:linear=true")
    limit = 0.78
    for _ in range(3):
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-af",
                        f"{eq},{ln},alimiter=limit={limit}:level=false:attack=2:release=50,aresample=44100", "-b:a", "256k", dst], check=True)
        m = ebur128(dst)
        if m["true_peak"] <= -1.0:
            break
        limit *= 0.88
    return {**m, "low_cut_db": round(lc, 1), "high_boost_db": round(hb, 1)}


# ---------- generowanie ----------
def generate(caption, bpm, key, duration, seeds, out_dir):
    from acestep.inference import GenerationParams, GenerationConfig, generate_music
    dit, _ = models()
    p = GenerationParams(task_type="text2music", thinking=False, caption=caption, lyrics="[Instrumental]", instrumental=True,
                         bpm=bpm, keyscale=key, timesignature="4", vocal_language="unknown", duration=duration, inference_steps=8)
    r = generate_music(dit, None, params=p, config=GenerationConfig(batch_size=len(seeds), audio_format="wav", use_random_seed=False, seeds=seeds), save_dir=out_dir)
    if not r.success:
        raise RuntimeError("generate: " + str(r.status_message)[:300])
    return [(a.get("path"), (a.get("params") or {}).get("seed")) for a in (r.audios or [])]


def callback(inp, payload):
    r = requests.post(inp["callback_url"], json={"job_id": inp["job_id"], "token": inp["token"], **payload}, timeout=30)
    log("callback", r.status_code, r.text[:200])
    return r.ok


def run(inp):
    t0 = time.time()
    callback(inp, {"status": "running"})
    work = tempfile.mkdtemp(prefix="brd-")
    tried = []
    try:
        n = max(1, min(4, int(inp.get("candidates", 2))))
        while len(tried) < MAX_ATTEMPTS:
            seeds = [random.randint(1, 2**31 - 1) for _ in range(min(n, MAX_ATTEMPTS - len(tried)))]
            t = time.time()
            outs = generate(inp["caption"], int(inp["bpm"]), inp["key"], int(inp["duration"]), seeds, os.path.join(work, str(len(tried))))
            log("gen", len(outs), f"{time.time() - t:.1f}s")
            for path, seed in outs:
                a = analyze(path, int(inp["bpm"]), inp["key"])
                a.update(path=path, seed=seed)
                log("wariant", json.dumps({k: v for k, v in a.items() if k != "path"}))
                tried.append(a)
            if any(a["passed"] for a in tried):
                break
        best = max(tried, key=lambda a: (a["passed"], a["score"], -a["vocal_db"]))
        if best["vocal_db"] > -12:
            raise RuntimeError(f"vocals_detected {best['vocal_db']} dB")
        dst = os.path.join(work, "final.mp3")
        fin = finish_audio(best["path"], dst)
        import librosa
        dur = float(librosa.get_duration(path=dst))
        with open(dst, "rb") as f:
            up = requests.put(inp["upload_url"], data=f, headers={"Content-Type": "audio/mpeg", "x-upsert": "true"}, timeout=120)
        if not up.ok:
            raise RuntimeError(f"upload {up.status_code} {up.text[:200]}")
        metrics = {"bpm": round(best["bpm"], 2), "key": best["key"], "duration": round(dur, 1), "lufs": fin["lufs"], "lra": fin["lra"],
                   "true_peak": fin["true_peak"], "vocal_db": best["vocal_db"], "seed": best["seed"], "passed_checks": best["passed"],
                   "variants": len(tried), "seconds": round(time.time() - t0, 1)}
        log("wynik", json.dumps(metrics))
        callback(inp, {"ok": True, "metrics": metrics})
        return {"ok": True, "metrics": metrics}
    except Exception as e:
        log("BŁĄD", traceback.format_exc()[-1500:])
        callback(inp, {"ok": False, "error": str(e)[:300]})
        return {"ok": False, "error": str(e)[:300]}


def runpod_handler(event):
    return run(event["input"])


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--wait-input":
        # tryb testowy na zwykłym podzie: modele ładowane od razu, potem czekanie na plik z zadaniem
        models(); log("MODELE GOTOWE")
        path = sys.argv[2]
        while not os.path.exists(path):
            time.sleep(1)
        print("RESULT", json.dumps(run(json.load(open(path)))), flush=True)
    elif len(sys.argv) > 1:
        print("RESULT", json.dumps(run(json.load(open(sys.argv[1])))), flush=True)
    else:
        import runpod
        models()
        runpod.serverless.start({"handler": runpod_handler})
