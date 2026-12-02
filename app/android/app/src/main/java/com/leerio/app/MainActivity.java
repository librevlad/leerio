package com.leerio.app;

import android.os.Bundle;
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
    }
}
