// Buduje statyczną stronę firmy (GitHub Pages) z tych samych tekstów co aplikacja: app/src/legal.ts.
// Uruchom: node scripts/build-site.mts  → katalog site/. Hosting: Vercel (projekt brd-studio, vercel.json) i GitHub Pages.
import fs from 'node:fs'
import path from 'node:path'
import { OWNER, PRIVACY, TERMS, UPDATED, type Doc } from '../app/src/legal.ts'
import { GLYPH, GLYPH_VIEWBOX } from '../app/src/components/glyph.ts'

const out = path.join(import.meta.dirname, '..', 'site')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out)
const assets = path.join(import.meta.dirname, 'strona')
for (const f of fs.readdirSync(assets)) fs.copyFileSync(path.join(assets, f), path.join(out, f))

const SITE = 'https://brd.tajskiprojects.pl/'
const IOS = 'https://apps.apple.com/pl/app/id6843141099'
const ANDROID = 'https://play.google.com/store/apps/details?id=pl.brdstudio.app'
const url = (file: string) => SITE + (file === 'index.html' ? '' : file.replace(/\.html$/, ''))
const indexed: string[] = []

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const logo = `<svg viewBox="0 0 1024 1024" width="40" height="40" aria-hidden="true"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF2E63"/><stop offset="1" stop-color="#FF8A00"/></linearGradient></defs><rect width="1024" height="1024" rx="228" fill="url(#g)"/><svg x="224" y="200" width="576" height="624" viewBox="${GLYPH_VIEWBOX}" fill="#fff">${GLYPH}</svg></svg>`

const nav = [['index.html', 'BRD Studio'], ['poradniki.html', 'Poradniki'], ['regulamin.html', 'Regulamin'], ['prywatnosc.html', 'Prywatność'], ['usuwanie-konta.html', 'Usuwanie konta']]
type Meta = { desc?: string; noindex?: boolean; ld?: object; article?: boolean }
function page(file: string, title: string, body: string, { desc = 'BRD Studio – aplikacja do nagrywania wokalu na bicie, miksu, BRD TUNE i masteringu.', noindex, ld, article }: Meta = {}) {
  if (!noindex) indexed.push(file)
  const head = noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${url(file)}">
<meta property="og:type" content="${article ? 'article' : 'website'}"><meta property="og:site_name" content="BRD Studio"><meta property="og:locale" content="pl_PL">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${url(file)}">
<meta property="og:image" content="${SITE}og.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Nagraj numer w telefonie – BRD Studio">
<meta name="twitter:card" content="summary_large_image"><meta name="apple-itunes-app" content="app-id=6843141099">${ld ? `\n<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>` : ''}`
  const links = nav.map(([f, t]) => `<a href="${f}"${f === file ? ' aria-current="page"' : ''}>${t}</a>`).join('')
  fs.writeFileSync(path.join(out, file), `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} – BRD Studio</title><meta name="description" content="${esc(desc)}">
${head}
<meta name="google-site-verification" content="90EBf2ZBgGimvIaCowUOnXjrrPPQF8q8WJxaDw01P94">
<meta name="google-site-verification" content="zdUjAySiyfUqD1ESOXZpwka-ddrqy2PJhPZ6t-d4M64">
<link rel="icon" href="icon.svg"><link rel="stylesheet" href="style.css"></head>
<body><header><a class="brand" href="index.html">${logo}<span>BRD Studio</span></a><nav>${links}</nav></header>
<main>${body}</main>
<footer><p>${esc(OWNER.name)} · ${esc(OWNER.address)} · NIP ${esc(OWNER.nip)} · <a href="mailto:${esc(OWNER.email)}">${esc(OWNER.email)}</a> · <a href="licencje.html">Licencje próbek</a></p></footer>
</body></html>
`)
}
const doc = (d: Doc) => `<h1>${esc(d.title)}</h1><p class="dim">Obowiązuje od ${esc(UPDATED)}</p>` +
  d.sections.map(([h, ps]) => `<section><h2>${esc(h)}</h2>${ps.map((p) => `<p>${esc(p)}</p>`).join('')}</section>`).join('')

const download = `<p class="cta"><a class="btn" href="${IOS}">Pobierz na iPhone’a</a><a class="btn" href="${ANDROID}">Pobierz na Androida</a></p>
<p class="center dim">Pierwszy utwór nagrasz i zmiksujesz za darmo, bez karty. Eksport pliku i master są w planie.</p>`
const shot = (f: string, alt: string) => `<img src="${f}.webp" width="600" height="1304" loading="lazy" alt="${esc(alt)}">`

// Poradniki: ogólne rady plus to, co aplikacja naprawdę robi. Bez obietnic, których darmowy utwór nie spełnia.
type Guide = { file: string; title: string; desc: string; lead: string; img: [string, string]; parts: [string, string[]][] }
const GUIDES: Guide[] = [
  {
    file: 'jak-nagrac-rap-telefonem.html', title: 'Jak nagrać rap telefonem',
    desc: 'Jak nagrać rap telefonem w domu: miejsce, odległość od mikrofonu, słuchawki, podejścia i miks. Prosty poradnik krok po kroku.',
    lead: 'Do pierwszego numeru wystarczy telefon, słuchawki przewodowe i cichy pokój. Najwięcej zmienia miejsce i odległość od mikrofonu, a nie sprzęt.',
    img: ['studio', 'Ekran nagrywania wokalu na bicie w BRD Studio'],
    parts: [
      ['1. Wybierz ciche i miękkie miejsce', ['Pusty pokój i łazienka dają pogłos, którego później trudno się pozbyć. Lepszy jest pokój z łóżkiem, zasłonami i dywanem albo miejsce przy otwartej szafie z ubraniami.', 'Zamknij okno, wyłącz wentylator i włącz w telefonie tryb samolotowy albo „Nie przeszkadzać”, żeby powiadomienie nie zepsuło podejścia.']],
      ['2. Ustaw telefon', ['Trzymaj mikrofon mniej więcej 15–20 cm od ust i lekko z boku. Dzięki temu „p” i „b” nie dmuchają prosto w mikrofon.', 'Oprzyj telefon na czymś stabilnym. Trzymany w ręce szeleści, a odległość ciągle się zmienia. Sprawdź też, czy nie zasłaniasz mikrofonu na dolnej krawędzi.']],
      ['3. Załóż słuchawki przewodowe', ['Bit słyszysz wtedy Ty, a nie mikrofon. Słuchawki Bluetooth mają duże i zmienne opóźnienie, dlatego do nagrywania lepsze są przewodowe.', 'Nie masz słuchawek? Zobacz <a href="nagrywanie-wokalu-bez-sluchawek.html">jak nagrać wokal bez słuchawek</a>.']],
      ['4. Zrób próbę głośności', ['Nagraj najgłośniejszy fragment zwrotki i posłuchaj. Jeśli słychać trzaski lub charczenie, odsuń się od mikrofonu.']],
      ['5. Nagraj kilka podejść', ['Pierwsze podejście to rozgrzewka. Nagraj całość trzy lub cztery razy i wybierz najlepsze, zamiast poprawiać jedno w nieskończoność.', 'Miej tekst na ekranie. W BRD Studio notatnik jest w tym samym projekcie co bit i nagranie.']],
      ['6. Zmiksuj', ['Ustaw głośność wokalu względem bitu, a potem dodaj efekty. Kolejność opisaliśmy w poradniku <a href="jak-zmiksowac-wokal-z-bitem.html">jak zmiksować wokal z bitem</a>.']],
    ],
  },
  {
    file: 'jak-zmiksowac-wokal-z-bitem.html', title: 'Jak zmiksować wokal z bitem',
    desc: 'Jak zmiksować wokal z bitem w telefonie: głośność, wyrównanie, odszumianie, strojenie, pogłos i różnica między miksem a masterem.',
    lead: 'Dobry miks to najpierw głośność, a dopiero potem efekty. Jeśli każde słowo da się zrozumieć przy cichym odsłuchu, jesteś blisko.',
    img: ['miks', 'Efekty wokalu, BRD TUNE i master w BRD Studio'],
    parts: [
      ['1. Wyrównaj wokal z bitem', ['Jeśli wokal stale spóźnia się albo wyprzedza bit, przesuń całą ścieżkę o kilkanaście milisekund. W BRD Studio służy do tego suwak „Przesunięcie”.']],
      ['2. Ustaw głośność', ['Zacznij od cichego bitu i podnoś wokal, aż zrozumiesz każde słowo. Potem ścisz telefon prawie do zera: wokal nadal powinien być czytelny.']],
      ['3. Oczyść nagranie', ['Odszumianie włącz tylko wtedy, gdy słychać szum pokoju lub wentylator. Za mocne ucina końcówki słów, więc posłuchaj cichych fragmentów.', '„Wygładzenie wokalu” w BRD Studio usuwa niski dół, wyrównuje głośność i łagodzi syczące „s”.']],
      ['4. Zrób miejsce w bicie', ['Gdy wokal ginie, nie zawsze trzeba go podgłaśniać. Opcja „Ściszaj bit pod wokalem” obniża bit o 3,5 dB tylko wtedy, gdy rapujesz.']],
      ['5. Strojenie i pogłos', ['BRD TUNE stroi wokal do tonacji bitu: delikatnie albo jako wyraźny efekt. Pogłos i delay dodawaj na końcu i oszczędnie, bo szybko rozmywają słowa.']],
      ['6. Posłuchaj na innym sprzęcie', ['Sprawdź numer w słuchawkach, na głośniku telefonu i w aucie. Zrób przerwę i wróć do niego następnego dnia ze świeżym uchem.']],
      ['Miks a master: czym się różnią?', ['Miks ustawia proporcje między wokalem i bitem. Master pracuje na gotowej całości: podnosi głośność do poziomu serwisów streamingowych i pilnuje, żeby szczyty nie przesterowały. W BRD Studio master jest w planie.']],
    ],
  },
  {
    file: 'nagrywanie-wokalu-bez-sluchawek.html', title: 'Jak nagrać wokal bez słuchawek',
    desc: 'Nagrywanie wokalu bez słuchawek: dlaczego bit wpada do mikrofonu, jak to ograniczyć i jak usunąć bit z nagrania.',
    lead: 'Da się, ale mikrofon nagra wtedy także bit z głośnika. Trzeba go ściszyć podczas nagrywania i usunąć po nagraniu.',
    img: ['katalog', 'Katalog bitów w BRD Studio'],
    parts: [
      ['Dlaczego bit w nagraniu przeszkadza', ['W miksie bit gra wtedy dwa razy: czysty i ten złapany przez mikrofon. Brzmi to jak echo, a każda zmiana głośności wokalu zmienia też bit.']],
      ['Jak ograniczyć problem', ['Ustaw głośność tak, żebyś ledwo słyszał rytm. Rapuj blisko mikrofonu, a głośnik skieruj od siebie.', 'Wybierz miękki pokój. Od gołych ścian bit odbija się i wraca do mikrofonu kilka razy.']],
      ['Jak usunąć bit z nagrania', ['Aplikacja, która zna bit, może go odjąć od nagrania. Tak działa BRD Studio: gdy nagrywasz bez słuchawek, usuwa z wokalu bit złapany przez mikrofon.', 'Najlepszy wynik i tak dają słuchawki. Im głośniejszy bit i większy pogłos w pokoju, tym więcej go zostaje.']],
      ['Najprostsze rozwiązanie', ['Zwykłe słuchawki przewodowe wystarczą, nawet jedna słuchawka w uchu. Jeśli telefon nie ma gniazda, użyj słuchawek USB-C lub Lightning. Bluetooth zostaw do odsłuchu, bo opóźnia dźwięk.', 'Resztę kroków znajdziesz w poradniku <a href="jak-nagrac-rap-telefonem.html">jak nagrać rap telefonem</a>.']],
    ],
  },
]

page('index.html', 'Studio nagrań w telefonie', `
<section class="hero"><h1>Studio nagrań <span class="grad">w telefonie</span></h1>
<p class="lead">Nagraj wokal na bicie, zmiksuj, wystrój BRD TUNE i zrób master gotowy do wydania. Bit wybierasz z katalogu BRD Studio albo wgrywasz własny.</p></section>
<div class="cards">
<div class="card"><h3>Nagrywanie na bicie</h3><p>Wokal w słuchawkach, wiele podejść, synchronizacja z bitem.</p></div>
<div class="card"><h3>Miks i BRD TUNE</h3><p>Głośność, wygładzenie i strojenie wokalu do tonacji bitu.</p></div>
<div class="card"><h3>Master</h3><p>Głośność jak w streamingu, bez przesterów na szczytach.</p></div>
<div class="card"><h3>Katalog bitów</h3><p>Gotowe bity BRD Studio w cenie subskrypcji albo Twój własny bit.</p></div>
</div>
<p class="center">Subskrypcja: 3 dni za darmo, potem 39,99 zł miesięcznie albo 439,99 zł rocznie. Odnawia się, dopóki jej nie anulujesz.</p>
${download}
<div class="shots">${shot('katalog', 'Katalog bitów w BRD Studio')}${shot('studio', 'Nagrywanie wokalu w BRD Studio')}${shot('miks', 'Efekty wokalu, BRD TUNE i master w BRD Studio')}</div>
<section><h2>Poradniki</h2>${GUIDES.map((g) => `<p><a href="${g.file}">${esc(g.title)}</a></p>`).join('')}</section>
<section><h2>Wydawca</h2><p>${esc(OWNER.name)}<br>${esc(OWNER.address)}<br>NIP ${esc(OWNER.nip)}<br>Kontakt: <a href="mailto:${esc(OWNER.email)}">${esc(OWNER.email)}</a></p></section>`, {
  desc: 'Nagraj wokal na bicie, zmiksuj go i wystrój BRD TUNE w telefonie. Pierwszy utwór za darmo, bez karty. iPhone i Android.',
  ld: { '@context': 'https://schema.org', '@type': 'MobileApplication', name: 'BRD Studio', url: SITE, image: `${SITE}og.jpg`, operatingSystem: 'iOS, Android', applicationCategory: 'MultimediaApplication', inLanguage: 'pl', installUrl: [IOS, ANDROID], publisher: { '@type': 'Organization', name: OWNER.name } },
})
for (const g of GUIDES) page(g.file, g.title, `<article><h1>${esc(g.title)}</h1><p class="lead">${esc(g.lead)}</p>
<div class="guide"><div>${g.parts.map(([h, ps]) => `<section><h2>${esc(h)}</h2>${ps.map((p) => `<p>${p}</p>`).join('')}</section>`).join('')}</div>${shot(...g.img)}</div></article>
<h2 class="center">Nagraj swój pierwszy numer</h2>${download}`, {
  desc: g.desc, article: true,
  ld: { '@context': 'https://schema.org', '@type': 'Article', headline: g.title, description: g.desc, image: `${SITE}og.jpg`, inLanguage: 'pl', datePublished: '2026-12-21', mainEntityOfPage: url(g.file), author: { '@type': 'Organization', name: 'BRD Studio', url: SITE } },
})
page('poradniki.html', 'Poradniki: nagrywanie i miks w telefonie', `<h1>Poradniki</h1><p class="lead">Nagrywanie i miks wokalu w telefonie, krok po kroku.</p>
<div class="cards">${GUIDES.map((g) => `<a class="card" href="${g.file}"><h3>${esc(g.title)}</h3><p>${esc(g.lead)}</p></a>`).join('')}</div>`, { desc: 'Poradniki BRD Studio: jak nagrać rap telefonem, jak zmiksować wokal z bitem i jak nagrywać bez słuchawek.' })
page('regulamin.html', 'Regulamin', doc(TERMS))
page('prywatnosc.html', 'Polityka prywatności', doc(PRIVACY))
// Próbki na licencjach CC BY użyte w bitach z katalogu: autor, licencja i lista bitów.
const PIANO = ['Rozbieg', 'Zaułek', 'Parkiet', 'Kruk', 'Kadr', 'Przylądek', 'Trybuna', 'Szron', 'Lato', 'Zjawa', 'Krypta', 'Sopel', 'Silnik', 'Katedra']
const DRUMS = [...PIANO.filter((b) => b !== 'Katedra'), 'Laser', 'Asfalt', 'Polana', 'Szept', 'Pustynia', 'Zasłona', 'Struna', 'Parada', 'Totem', 'Palma', 'Mgławica', 'Furia', 'Sprężyna', 'Obłok']
page('licencje.html', 'Licencje próbek', `<h1>Licencje próbek</h1><p class="lead">W części bitów z katalogu BRD Studio grają instrumenty nagrane i udostępnione przez innych autorów. Dziękujemy.</p>
<section><h2>Perkusja: MuldjordKit</h2><p>Autor: Lars Muldjord. Licencja: <a href="https://creativecommons.org/licenses/by/4.0/deed.pl">CC BY 4.0</a>. Próbki zostały zmiksowane i przetworzone.</p><p>Bity: ${DRUMS.join(', ')}.</p></section>
<section><h2>Fortepian: Salamander Grand Piano V3</h2><p>Autor: Alexander Holm. Licencja: <a href="https://creativecommons.org/licenses/by/3.0/deed.pl">CC BY 3.0</a>. Próbki zostały zmiksowane i przetworzone.</p><p>Bity: ${PIANO.join(', ')}.</p></section>`, { desc: 'Autorzy i licencje próbek użytych w bitach z katalogu BRD Studio.' })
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
<script>if (/error/.test(location.hash + location.search)) { document.getElementById('ok').hidden = true; document.getElementById('err').hidden = false }</script>`, { noindex: true })

fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexed.map((f) => `<url><loc>${url(f)}</loc></url>`).join('\n')}\n</urlset>\n`)
fs.writeFileSync(path.join(out, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n`)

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
a.card{text-decoration:none;color:var(--text)}.cta{display:flex;flex-wrap:wrap;gap:12px;justify-content:center;margin:28px 0 8px}.btn{background:var(--grad);color:#0A0A0F;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:999px}
.shots{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:28px 0}.shots img,.guide img{width:100%;height:auto;border-radius:18px;border:1px solid var(--line)}
.guide{display:grid;grid-template-columns:1fr 240px;gap:32px;align-items:start}@media(max-width:640px){.guide{grid-template-columns:1fr}.guide img{max-width:260px;margin:0 auto;display:block}}
footer{border-top:1px solid var(--line);padding:20px;text-align:center;font-size:13px}footer p{margin:0}
`)
console.log('site/:', fs.readdirSync(out).join(', '))
