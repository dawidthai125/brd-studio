package pl.brdstudio.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.os.Build;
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
// wyciszamy WebView. W tle aplikacji nie widać w nagraniu i wykrywanie milczy – wtedy też jest cisza.
// Wszystkie pola tylko z wątku UI.
@CapacitorPlugin(name = "AudioGuard")
public class AudioGuardPlugin extends Plugin {

    private boolean blocked = false;
    private boolean started = true;
    private boolean recorded = false;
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
        started = true;
        update();
    }

    @Override
    protected void handleOnStop() {
        started = false;
        update();
    }

    @Override
    protected void handleOnDestroy() {
        unwatch();
    }

    private void update() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return;
        if (blocked && callback == null) {
            callback = (state) -> onState(state);
            recorded = getActivity().getWindowManager().addScreenRecordingCallback(getContext().getMainExecutor(), callback)
                == WindowManager.SCREEN_RECORDING_STATE_VISIBLE;
        } else if (!blocked) {
            unwatch();
        }
        apply();
    }

    private void onState(int state) {
        if (callback == null) return; // spóźnione zdarzenie po wyrejestrowaniu
        recorded = state == WindowManager.SCREEN_RECORDING_STATE_VISIBLE;
        apply();
    }

    private void unwatch() {
        if (callback != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            getActivity().getWindowManager().removeScreenRecordingCallback(callback);
        }
        callback = null;
        recorded = false;
    }

    private void apply() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) {
            WebViewCompat.setAudioMuted(getBridge().getWebView(), blocked && (recorded || !started));
        }
        JSObject data = new JSObject();
        data.put("active", blocked && recorded);
        notifyListeners("recording", data, true);
    }
}
