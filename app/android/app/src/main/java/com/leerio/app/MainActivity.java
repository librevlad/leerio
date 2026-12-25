package com.leerio.app;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AudioPermissionPlugin.class);
        registerPlugin(NarrationPlugin.class);
        registerPlugin(PlayBillingPlugin.class);
        registerPlugin(BackupPlugin.class);
        registerPlugin(AudioIdentityPlugin.class);
        registerPlugin(ListeningSharePlugin.class);
        registerPlugin(CloudTransferPlugin.class);
        registerPlugin(AudioFocusPlugin.class);
        registerPlugin(DocumentTextPlugin.class);
        registerPlugin(NativePlaybackPlugin.class);
        super.onCreate(savedInstanceState);
        // Capacitor leaves Back to the app: without this it closes the activity and stops the audio
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView page = getBridge().getWebView();
                if (page.canGoBack()) page.goBack();
                else moveTaskToBack(true);
            }
        });
    }
}
