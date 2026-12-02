package com.leerio.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Real installed APK smoke test: the bundled WebView and the native bridge must both load. */
@RunWith(AndroidJUnit4.class)
public class NativeBridgeTest {
    @Test
    public void loadsBundledAppAndRegistersNativePlugins() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(45);
            String last = "";
            do {
                CountDownLatch latch = new CountDownLatch(1);
                AtomicReference<String> result = new AtomicReference<>("");
                scenario.onActivity(activity -> {
                    if (activity.getBridge() == null) {
                        latch.countDown();
                        return;
                    }
                    activity.getBridge().getWebView().evaluateJavascript(
                        "Boolean(document.getElementById('app') && document.getElementById('app').childElementCount"
                        + " && window.Capacitor && ['AudioPermission','Narration','PlayBilling','LeerioBackup',"
                        + "'AudioIdentity','ListeningShare','CloudTransfer','LeerioAudioFocus','DocumentText','NativePlayback'].every(n => Capacitor.isPluginAvailable(n)))",
                        value -> { result.set(value); latch.countDown(); }
                    );
                });
                assertTrue("WebView did not answer", latch.await(5, TimeUnit.SECONDS));
                last = result.get();
                if ("true".equals(last)) break;
                Thread.sleep(500);
            } while (System.nanoTime() < deadline);
            assertEquals("Bundled UI or native bridge did not load", "true", last);
        }
    }
}
