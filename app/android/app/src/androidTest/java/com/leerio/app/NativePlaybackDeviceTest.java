package com.leerio.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assume.assumeTrue;

import android.content.ComponentName;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import androidx.annotation.RequiresApi;
import androidx.lifecycle.Lifecycle;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.google.common.util.concurrent.ListenableFuture;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Synthetic audio only: exercise the real media service, not a mocked WebView. */
@RunWith(AndroidJUnit4.class)
@androidx.annotation.OptIn(markerClass = UnstableApi.class)
public class NativePlaybackDeviceTest {
    private void main(Runnable action) {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(action);
    }

    private void await(BooleanSupplier condition, String message) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        do {
            AtomicReference<Boolean> ok = new AtomicReference<>(false);
            main(() -> ok.set(condition.getAsBoolean()));
            if (ok.get()) return;
            Thread.sleep(200);
        } while (System.nanoTime() < deadline);
        throw new AssertionError(message);
    }

    @RequiresApi(29)
    private Uri fixture(Context context, String folder, String filename) throws Exception {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Audio.Media.DISPLAY_NAME, filename);
        values.put(MediaStore.Audio.Media.MIME_TYPE, "audio/wav");
        values.put(MediaStore.Audio.Media.RELATIVE_PATH, "Audiobooks/" + folder + "/");
        values.put(MediaStore.Audio.Media.IS_PENDING, 1);
        Uri uri = context.getContentResolver().insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values);
        assertNotNull(uri);
        try {
            int sampleRate = 8000;
            int samples = sampleRate * 30;
            ByteBuffer bytes = ByteBuffer.allocate(44 + samples * 2).order(ByteOrder.LITTLE_ENDIAN);
            bytes.put(new byte[] {'R','I','F','F'}).putInt(36 + samples * 2);
            bytes.put(new byte[] {'W','A','V','E','f','m','t',' '}).putInt(16);
            bytes.putShort((short) 1).putShort((short) 1).putInt(sampleRate).putInt(sampleRate * 2);
            bytes.putShort((short) 2).putShort((short) 16).put(new byte[] {'d','a','t','a'}).putInt(samples * 2);
            for (int i = 0; i < samples; i++) bytes.putShort((short) (Math.sin(i * 0.15) * 80));
            try (OutputStream out = context.getContentResolver().openOutputStream(uri)) {
                assertNotNull(out);
                out.write(bytes.array());
            }
            values.clear();
            values.put(MediaStore.Audio.Media.IS_PENDING, 0);
            context.getContentResolver().update(uri, values, null, null);
            return uri;
        } catch (Exception error) {
            context.getContentResolver().delete(uri, null, null);
            throw error;
        }
    }

    @Test
    public void aPlaceIsForgottenByBookAndWithThePerson() {
        NativeBookCatalog catalog = new NativeBookCatalog(InstrumentationRegistry.getInstrumentation().getTargetContext());
        for (String id : new String[] {"fs:one: a", "fs:two"}) {
            catalog.savePosition(id, 1, 5000, 1);
            catalog.saveRate(id, 1.5f);
        }
        catalog.forget("fs:one: a");
        assertEquals(0, catalog.position("fs:one: a").length());
        assertEquals(5000, catalog.position("fs:two").optLong("ms"));
        catalog.forget("");
        assertEquals(0, catalog.position("fs:two").length());
        assertEquals(1f, catalog.rate("fs:two"), 0);
    }

    @Test
    public void nativePlaylistSurvivesActivityBackgroundAndSavesPosition() throws Exception {
        assumeTrue(Build.VERSION.SDK_INT >= 29);
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeBookCatalog catalog = new NativeBookCatalog(context);
        JSONObject previous = catalog.books();
        boolean enabled = catalog.enabled();
        boolean external = catalog.externalAllowed();
        String folder = "LeerioSmoke" + System.currentTimeMillis();
        String id = "fs:" + folder;
        List<Uri> fixtures = new ArrayList<>();
        AtomicReference<ListenableFuture<MediaController>> connection = new AtomicReference<>();
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            JSONArray tracks = new JSONArray();
            for (int i = 0; i < 2; i++) {
                String name = "chapter" + i + ".wav";
                fixtures.add(fixture(context, folder, name));
                tracks.put(new JSONObject().put("filename", name).put("path", "Audiobooks/" + folder + "/" + name));
            }
            JSONObject book = new JSONObject().put("id", id).put("title", "Synthetic audiobook")
                .put("author", "Leerio test").put("tracks", tracks).put("rate", 1);
            catalog.publish(new JSONObject().put(id, book));
            catalog.enable(true);
            catalog.allowExternal(true);
            main(() -> connection.set(new MediaController.Builder(context,
                new SessionToken(context, new ComponentName(context, NativePlaybackService.class))).buildAsync()));
            MediaController controller = connection.get().get(30, TimeUnit.SECONDS);
            main(() -> {
                controller.setMediaItem(new MediaItem.Builder().setMediaId(NativeBookCatalog.trackId(id, 1)).build(), 2000);
                controller.prepare();
                controller.play();
            });
            await(() -> {
                NativePlaybackService service = NativePlaybackService.instance;
                if (service == null) return false;
                Player p = service.actualPlayer();
                return p.getMediaItemCount() == 2 && p.getCurrentMediaItemIndex() == 1 && p.isPlaying()
                    && p.getCurrentPosition() >= 2000;
            }, "Native second chapter did not start");
            AtomicReference<Long> before = new AtomicReference<>();
            main(() -> before.set(NativePlaybackService.instance.actualPlayer().getCurrentPosition()));
            scenario.moveToState(Lifecycle.State.CREATED);
            await(() -> NativePlaybackService.instance != null
                && NativePlaybackService.instance.actualPlayer().isPlaying()
                && NativePlaybackService.instance.actualPlayer().getCurrentPosition() > before.get() + 1000,
                "Native audio did not continue while the activity was stopped");
            main(controller::pause);
            await(() -> !NativePlaybackService.instance.actualPlayer().isPlaying()
                && catalog.position(id).optInt("track", -1) == 1
                && catalog.position(id).optLong("ms", 0) >= before.get(), "Position was not saved on pause");
            assertEquals(1, catalog.position(id).optInt("track"));
            assertTrue(catalog.position(id).optLong("ms") >= 2000);
            main(() -> { controller.stop(); controller.clearMediaItems(); });
        } finally {
            if (connection.get() != null) main(() -> MediaController.releaseFuture(connection.get()));
            catalog.publish(previous);
            catalog.enable(enabled);
            catalog.allowExternal(external);
            context.stopService(new Intent(context, NativePlaybackService.class));
            for (Uri uri : fixtures) context.getContentResolver().delete(uri, null, null);
        }
    }
}
