import UIKit
import Capacitor

// Darmowy utwór: iOS nie pozwala zablokować nagrywania dźwięku aplikacji, więc zgłaszamy nagrywanie ekranu
// (także AirPlay i klonowanie ekranu), a warstwa web wycisza dźwięk (setOutputMuted w audio.ts).
// Odpowiednik AudioGuardPlugin.java z Androida. Stan zmieniany tylko w wątku głównym.
@objc(AudioGuardPlugin)
public class AudioGuardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AudioGuardPlugin"
    public let jsName = "AudioGuard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setBlocked", returnType: CAPPluginReturnPromise)
    ]

    private var blocked = false
    private var active = false

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(captureChanged), name: UIScreen.capturedDidChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(captureChanged), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc func setBlocked(_ call: CAPPluginCall) {
        let value = call.getBool("blocked") ?? false
        DispatchQueue.main.async {
            self.blocked = value
            self.update()
            call.resolve()
        }
    }

    @objc private func captureChanged() {
        DispatchQueue.main.async { self.update() }
    }

    private func update() {
        let screen = bridge?.viewController?.view.window?.windowScene?.screen ?? UIScreen.main
        let now = blocked && screen.isCaptured
        if now == active { return }
        active = now
        notifyListeners("recording", data: ["active": now], retainUntilConsumed: true)
    }
}

class BrdViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AudioGuardPlugin())
    }
}
