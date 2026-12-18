// Buduje statyczną stronę firmy (GitHub Pages) z tych samych tekstów co aplikacja: app/src/legal.ts.
// Uruchom: node scripts/build-site.mts  → katalog site/. Hosting: Vercel (projekt brd-studio, vercel.json) i GitHub Pages.
import fs from 'node:fs'
import path from 'node:path'
import { OWNER, PRIVACY, TERMS, UPDATED, type Doc } from '../app/src/legal.ts'
import { GLYPH, GLYPH_VIEWBOX } from '../app/src/components/glyph.ts'

const out = path.join(import.meta.dirname, '..', 'site')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out)

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const logo = `<svg viewBox="0 0 1024 1024" width="40" height="40" aria-hidden="true"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF2E63"/><stop offset="1" stop-color="#FF8A00"/></linearGradient></defs><rect width="1024" height="1024" rx="228" fill="url(#g)"/><svg x="224" y="200" width="576" height="624" viewBox="${GLYPH_VIEWBOX}" fill="#fff">${GLYPH}</svg></svg>`

const nav = [['index.html', 'BRD Studio'], ['regulamin.html', 'Regulamin'], ['prywatnosc.html', 'Prywatność'], ['usuwanie-konta.html', 'Usuwanie konta']]
function page(file: string, title: string, body: string) {
  const links = nav.map(([f, t]) => `<a href="${f}"${f === file ? ' aria-current="page"' : ''}>${t}</a>`).join('')
  fs.writeFileSync(path.join(out, file), `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} – BRD Studio</title><meta name="description" content="BRD Studio – aplikacja do nagrywania wokalu na bicie, miksu, BRD TUNE i masteringu.">
<meta name="google-site-verification" content="90EBf2ZBgGimvIaCowUOnXjrrPPQF8q8WJxaDw01P94">
<link rel="icon" href="icon.svg"><link rel="stylesheet" href="style.css"></head>
<body><header><a class="brand" href="index.html">${logo}<span>BRD Studio</span></a><nav>${links}</nav></header>
<main>${body}</main>
<footer><p>${esc(OWNER.name)} · ${esc(OWNER.address)} · NIP ${esc(OWNER.nip)} · <a href="mailto:${esc(OWNER.email)}">${esc(OWNER.email)}</a></p></footer>
</body></html>
`)
}
const doc = (d: Doc) => `<h1>${esc(d.title)}</h1><p class="dim">Obowiązuje od ${esc(UPDATED)}</p>` +
  d.sections.map(([h, ps]) => `<section><h2>${esc(h)}</h2>${ps.map((p) => `<p>${esc(p)}</p>`).join('')}</section>`).join('')

page('index.html', 'Studio nagrań w telefonie', `
<section class="hero"><h1>Studio nagrań <span class="grad">w telefonie</span></h1>
<p class="lead">Nagraj wokal na bicie, zmiksuj, wystrój BRD TUNE i zrób master gotowy do wydania. Bit wybierasz z katalogu BRD Studio albo wgrywasz własny.</p></section>
<div class="cards">
<div class="card"><h3>Nagrywanie na bicie</h3><p>Wokal w słuchawkach, wiele podejść, synchronizacja z bitem.</p></div>
<div class="card"><h3>Miks i BRD TUNE</h3><p>Głośność, wygładzenie i strojenie wokalu do tonacji bitu.</p></div>
<div class="card"><h3>Master</h3><p>Głośność jak w streamingu, bez przesterów na szczytach.</p></div>
<div class="card"><h3>Katalog bitów</h3><p>Gotowe bity BRD Studio w cenie subskrypcji albo Twój własny bit.</p></div>
</div>
<p class="center">Pierwszy utwór za darmo, bez karty. Potem subskrypcja: 39,99 zł miesięcznie albo 439,99 zł rocznie.</p>
<p class="center">Pobierz: <a href="https://apps.apple.com/pl/app/id6843141099">App Store</a> · <a href="https://play.google.com/store/apps/details?id=pl.brdstudio.app">Google Play</a></p>
<section><h2>Wydawca</h2><p>${esc(OWNER.name)}<br>${esc(OWNER.address)}<br>NIP ${esc(OWNER.nip)}<br>Kontakt: <a href="mailto:${esc(OWNER.email)}">${esc(OWNER.email)}</a></p></section>`)
page('regulamin.html', 'Regulamin', doc(TERMS))
page('prywatnosc.html', 'Polityka prywatności', doc(PRIVACY))
page('usuwanie-konta.html', 'Usuwanie konta', `<h1>Usuwanie konta BRD Studio</h1>
<section><h2>W aplikacji (od razu)</h2><p>Otwórz aplikację → Konto → Usuń konto → wpisz USUŃ i potwierdź. Konto i dane znikają natychmiast.</p></section>
<section><h2>Bez aplikacji</h2><p>Napisz na <a href="mailto:${esc(OWNER.email)}?subject=Usuni%C4%99cie%20konta%20BRD%20Studio">${esc(OWNER.email)}</a> z adresu, którym logujesz się do BRD Studio, z tematem „Usunięcie konta BRD Studio”. Usuniemy konto w ciągu 14 dni i potwierdzimy to mailowo.</p></section>
<section><h2>Co usuwamy</h2><p>Konto, projekty, nagrania wokalu, bity, miksy, mastery, historię i saldo BRD Coins. Kopie zapasowe wygasają najpóźniej po 30 dniach. Wyjątek: jeśli korzystałeś z darmowego utworu, zostają jednokierunkowe skróty adresu e-mail, identyfikatora logowania i identyfikatora telefonu (nie da się z nich odczytać tych danych). Trzymamy je 24 miesiące od rozpoczęcia darmowego utworu, żeby przysługiwał raz na osobę i telefon, a potem kasujemy. Dane o płatnościach możemy przechowywać dłużej, jeśli wymaga tego prawo podatkowe.</p></section>
<section><h2>Subskrypcja</h2><p>Usunięcie konta nie anuluje subskrypcji w sklepie. Anuluj ją w ustawieniach App Store albo Google Play.</p></section>`)

// Strona po kliknięciu linku potwierdzającego z maila (Site URL i emailRedirectTo w Supabase Auth).
page('konto-potwierdzone.html', 'E-mail potwierdzony', `<div id="ok"><h1>E-mail potwierdzony</h1>
<p class="lead">Twoje konto BRD Studio jest aktywne. Wróć do aplikacji i zaloguj się tym e-mailem i hasłem.</p></div>
<div id="err" hidden><h1>Link wygasł albo był już użyty</h1>
<p class="lead">Otwórz aplikację BRD Studio, wybierz „Użyj e-maila”, spróbuj się zalogować i dotknij „Wyślij link ponownie”. Jeśli logowanie już działa – konto jest potwierdzone.</p></div>
<script>if (/error/.test(location.hash + location.search)) { document.getElementById('ok').hidden = true; document.getElementById('err').hidden = false }</script>`)

fs.writeFileSync(path.join(out, 'icon.svg'), logo.replace('width="40" height="40" ', 'xmlns="http://www.w3.org/2000/svg" ').replace('<svg x=', '<svg xmlns="http://www.w3.org/2000/svg" x='))
fs.writeFileSync(path.join(out, 'style.css'), `:root{--bg:#0A0A0F;--card:#14141C;--line:#24243A;--text:#F5F5FA;--muted:#9C9CB4;--grad:linear-gradient(135deg,#FF2E63,#FF8A00)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between;padding:16px clamp(16px,5vw,48px);border-bottom:1px solid var(--line)}
.brand{display:flex;gap:10px;align-items:center;color:var(--text);text-decoration:none;font-weight:800;font-size:18px}
nav{display:flex;flex-wrap:wrap;gap:6px}nav a{color:var(--muted);text-decoration:none;padding:6px 12px;border-radius:999px}nav a[aria-current]{color:var(--text);background:var(--card)}
main{max-width:820px;margin:0 auto;padding:32px clamp(16px,5vw,32px) 48px}h1{font-size:clamp(28px,5vw,44px);line-height:1.15;margin:8px 0 12px}h2{font-size:18px;margin:28px 0 6px}
p{color:var(--muted)}a{color:#FF8A3D}.dim{color:#6C6C84;font-size:14px}.center{text-align:center}
.grad{background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent}.lead{font-size:19px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:28px 0}.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px}.card h3{margin:0 0 4px;font-size:16px}.card p{margin:0;font-size:14px}
footer{border-top:1px solid var(--line);padding:20px;text-align:center;font-size:13px}footer p{margin:0}
`)
console.log('site/:', fs.readdirSync(out).join(', '))
