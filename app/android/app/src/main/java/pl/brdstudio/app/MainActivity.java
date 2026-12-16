package pl.brdstudio.app;

import android.graphics.Color;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DownloadsPlugin.class);
        registerPlugin(AudioGuardPlugin.class);
        super.onCreate(savedInstanceState);
        // Zawsze jasne ikony: domyślny styl (auto) przy zmianie motywu telefonu wraca do ciemnych ikon na ciemnym tle.
        SystemBarStyle ciemne = SystemBarStyle.dark(Color.TRANSPARENT);
        EdgeToEdge.enable(this, ciemne, ciemne);
    }
}
