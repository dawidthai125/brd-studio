// Test: jak WKWebView podaje stronie lokalne pliki audio przez schemat capacitor:// (kopia logiki WebViewAssetHandler z Capacitor 9).
// Pliki multimedialne dostają URLResponse (bez kodu HTTP), reszta HTTPURLResponse 200. Uruchomienie: swift tools/ios-odczyt.swift
import AppKit
import WebKit

func wav(_ seconds: Int) -> Data {
    let sr = 8000, n = sr * seconds
    var d = Data()
    func u32(_ v: Int) { withUnsafeBytes(of: UInt32(v).littleEndian) { d.append(contentsOf: $0) } }
    func u16(_ v: Int) { withUnsafeBytes(of: UInt16(v).littleEndian) { d.append(contentsOf: $0) } }
    d.append("RIFF".data(using: .ascii)!); u32(36 + n * 2); d.append("WAVEfmt ".data(using: .ascii)!)
    u32(16); u16(1); u16(1); u32(sr); u32(sr * 2); u16(2); u16(16)
    d.append("data".data(using: .ascii)!); u32(n * 2)
    for i in 0..<n { u16((i * 37) % 2000) }
    return d
}
let html = """
<script>
(async () => {
  const out = []
  for (const p of ['/f/2.wav', '/f/5.wav', '/f/8.wav', '/f/2.wav', '/f/5.dat']) {
    const o = { p }
    try {
      const r = await fetch('capacitor://localhost' + p)
      o.ok = r.ok; o.status = r.status; o.type = r.type
      const b = await r.arrayBuffer(); o.bytes = b.byteLength
      const c = new OfflineAudioContext(1, 1, 8000)
      o.seconds = (await c.decodeAudioData(b)).duration
    } catch (e) { o.error = String(e) }
    out.push(o)
  }
  webkit.messageHandlers.wynik.postMessage(JSON.stringify({ ua: navigator.userAgent, out }, null, 1))
})()
</script>
"""
class H: NSObject, WKURLSchemeHandler, WKScriptMessageHandler {
    func webView(_ w: WKWebView, start t: WKURLSchemeTask) {
        let url = t.request.url!
        if url.path.hasPrefix("/f/") {
            let data = wav(Int(url.deletingPathExtension().lastPathComponent)!)
            if url.pathExtension == "wav" {
                t.didReceive(URLResponse(url: url, mimeType: "audio/wav", expectedContentLength: data.count, textEncodingName: nil))
            } else {
                t.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "audio/wav"])!)
            }
            t.didReceive(data)
        } else {
            t.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/html"])!)
            t.didReceive(html.data(using: .utf8)!)
        }
        t.didFinish()
    }
    func webView(_ w: WKWebView, stop t: WKURLSchemeTask) {}
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { print(m.body); exit(0) }
}
let h = H(), cfg = WKWebViewConfiguration()
cfg.setURLSchemeHandler(h, forURLScheme: "capacitor")
cfg.userContentController.add(h, name: "wynik")
let web = WKWebView(frame: .init(x: 0, y: 0, width: 300, height: 300), configuration: cfg)
web.load(URLRequest(url: URL(string: "capacitor://localhost/")!))
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { print("BRAK WYNIKU po 60 s"); exit(1) }
RunLoop.main.run()
