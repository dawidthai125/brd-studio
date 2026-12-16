package pl.brdstudio.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.function.Consumer;

// Darmowy utwór: blokada nagrywania dźwięku aplikacji.
// Android 10+: polityka przechwytywania (zwykłe aplikacje nagrywające dostają ciszę).
// Android 15+: systemowa nagrywarka (np. Samsung) omija tę politykę, więc przy wykrytym nagrywaniu ekranu
// warstwa web wycisza głośnik (setOutputMuted w audio.ts, tak jak na iOS). NIE wyciszamy wtedy WebView: zdjęcie
// setAudioMuted zatrzymuje AudioContext i ucina nagrywany wokal (zmierzone na S23: 0:06 zamiast 0:15).
// W tle aplikacji nie widać w nagraniu i wykrywanie milczy, a wokal i tak się nie nagrywa – tam wyciszamy cały WebView.
// Przy wyjściu z aplikacji NOT_VISIBLE przychodzi ok. 0,4 s przed onStop (zmierzone na S23), a po powrocie
// VISIBLE może przyjść już po onStart, więc dźwięk włączamy z opóźnieniem, a wyciszamy od razu.
// Wszystkie pola tylko z wątku UI.
@CapacitorPlugin(name = "AudioGuard")
public class AudioGuardPlugin extends Plugin {

    private static final long UNMUTE_DELAY_MS = 2000;
    private static final long RESUME_DELAY_MS = 500;

    private boolean blocked = false;
    private boolean started = true;
    private boolean visible = false; // ostatni stan z systemu
    private boolean recorded = false; // stan z opóźnionym wyłączeniem

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable unmute = () -> {
        recorded = false;
        apply();
    };
    private final Runnable resume = () -> {
        started = true;
        if (recorded && !visible) handler.postDelayed(unmute, UNMUTE_DELAY_MS);
        apply();
    };
    private Consumer<Integer> callback = null;

    @PluginMethod
    public void setBlocked(PluginCall call) {
        boolean value = Boolean.TRUE.equals(call.getBoolean("blocked", false));
        getActivity().runOnUiThread(() -> {
            blocked = value;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
                am.setAllowedCapturePolicy(blocked ? AudioAttributes.ALLOW_CAPTURE_BY_NONE : AudioAttributes.ALLOW_CAPTURE_BY_ALL);
            }
            update();
            call.resolve();
        });
    }

    @Override
    protected void handleOnStart() {
        update();
        handler.removeCallbacks(resume);
        if (!started) handler.postDelayed(resume, RESUME_DELAY_MS);
    }

    @Override
    protected void handleOnStop() {
        started = false;
        handler.removeCallbacks(resume);
        handler.removeCallbacks(unmute); // w tle i tak cisza; odliczanie rusza po powrocie
        update();
    }

    @Override
    protected void handleOnDestroy() {
        handler.removeCallbacks(resume);
        unwatch();
    }

    private void update() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return;
        if (blocked && callback == null) {
            callback = (state) -> onState(state);
            visible = getActivity().getWindowManager().addScreenRecordingCallback(getContext().getMainExecutor(), callback)
                == WindowManager.SCREEN_RECORDING_STATE_VISIBLE;
            recorded = visible;
        } else if (!blocked) {
            unwatch();
        }
        apply();
    }

    private void onState(int state) {
        if (callback == null) return; // spóźnione zdarzenie po wyrejestrowaniu
        handler.removeCallbacks(unmute);
        visible = state == WindowManager.SCREEN_RECORDING_STATE_VISIBLE;
        if (visible) {
            recorded = true;
            apply();
        } else if (started && recorded) {
            handler.postDelayed(unmute, UNMUTE_DELAY_MS);
        }
    }

    private void unwatch() {
        handler.removeCallbacks(unmute);
        if (callback != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            getActivity().getWindowManager().removeScreenRecordingCallback(callback);
        }
        callback = null;
        visible = false;
        recorded = false;
    }

    private void apply() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) {
            WebViewCompat.setAudioMuted(getBridge().getWebView(), blocked && !started);
        }
        JSObject data = new JSObject();
        data.put("active", blocked && recorded);
        notifyListeners("recording", data, true);
    }
}
