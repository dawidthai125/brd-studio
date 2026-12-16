package pl.brdstudio.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.os.Build;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Darmowy utwór: blokada nagrywania dźwięku aplikacji przez inne aplikacje (Android 10+).
@CapacitorPlugin(name = "AudioGuard")
public class AudioGuardPlugin extends Plugin {

    @PluginMethod
    public void setBlocked(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            boolean blocked = Boolean.TRUE.equals(call.getBoolean("blocked", false));
            am.setAllowedCapturePolicy(blocked ? AudioAttributes.ALLOW_CAPTURE_BY_NONE : AudioAttributes.ALLOW_CAPTURE_BY_ALL);
        }
        call.resolve();
    }
}
