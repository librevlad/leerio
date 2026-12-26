package com.leerio.app;

import android.content.ComponentName;
import android.os.Handler;
import android.os.Looper;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;
import org.json.JSONObject;

/** Activity-owned controller; destroying it must never stop the service's audio. */
@androidx.annotation.OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativePlayback")
public final class NativePlaybackPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private NativeBookCatalog catalog;
    private ListenableFuture<MediaController> connection;
    private MediaController controller;
    private boolean destroyed;

    @Override public void load() {
        catalog = new NativeBookCatalog(getContext());
        main.post(poll);
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (destroyed) return;
            if (controller != null && controller.isConnected()) notifyListeners("state", snapshot());
            main.postDelayed(this, 500);
        }
    };

    private interface Operation { void run(MediaController player) throws Exception; }

    private void withController(PluginCall call, Operation operation) {
        main.post(() -> {
            if (destroyed) { call.reject("Player disconnected"); return; }
            if (connection == null || (controller != null && !controller.isConnected())) {
                if (connection != null) MediaController.releaseFuture(connection);
                controller = null;
                connection = new MediaController.Builder(getContext(),
                    new SessionToken(getContext(), new ComponentName(getContext(), NativePlaybackService.class)))
                    .buildAsync();
            }
            ListenableFuture<MediaController> pending = connection;
            pending.addListener(() -> {
                if (destroyed || pending != connection) { call.reject("Player disconnected"); return; }
                try {
                    controller = pending.get();
                    operation.run(controller);
                } catch (Exception error) {
                    call.reject("Native playback failed");
                }
            }, command -> main.post(command));
        });
    }

    private JSObject snapshot() {
        JSObject result = new JSObject();
        NativePlaybackService service = NativePlaybackService.instance;
        Player source = service == null ? controller : service.actualPlayer();
        MediaItem item = source == null ? null : source.getCurrentMediaItem();
        result.put("bookId", item == null ? "" : NativeBookCatalog.sourceId(item.mediaId));
        result.put("trackIndex", item == null ? 0 : NativeBookCatalog.trackIndex(item.mediaId));
        result.put("trackCount", source == null ? 0 : source.getMediaItemCount());
        result.put("seconds", source == null ? 0 : Math.max(0, source.getCurrentPosition()) / 1000d);
        long duration = source == null ? 0 : source.getDuration();
        result.put("duration", duration == C.TIME_UNSET ? 0 : Math.max(0, duration) / 1000d);
        result.put("playing", source != null && source.isPlaying());
        result.put("requestedPlay", source != null && source.getPlayWhenReady() && source.getPlaybackState() != Player.STATE_ENDED);
        result.put("loading", source != null && item != null && (source.getPlaybackState() == Player.STATE_BUFFERING || source.getPlaybackState() == Player.STATE_IDLE));
        result.put("error", source != null && source.getPlayerError() != null);
        result.put("speed", source == null ? 1 : source.getPlaybackParameters().speed);
        Integer sleep = service == null ? null : service.sleepMinutes();
        result.put("sleep", sleep == null ? JSONObject.NULL : sleep);
        return result;
    }

    @PluginMethod public void configure(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled"));
        catalog.enable(enabled);
        catalog.allowExternal(enabled && Boolean.TRUE.equals(call.getBoolean("external", true)));
        if (!enabled && NativePlaybackService.instance != null) {
            withController(call, p -> { p.pause(); p.stop(); p.clearMediaItems(); call.resolve(); });
        } else call.resolve();
    }

    @PluginMethod public void publish(PluginCall call) {
        try {
            JSObject books = call.getObject("books");
            if (books == null) throw new IllegalArgumentException();
            catalog.publish(books);
            main.post(() -> {
                if (NativePlaybackService.instance != null) NativePlaybackService.instance.refreshLibrary();
            });
            call.resolve();
        } catch (Exception error) { call.reject("Invalid local library"); }
    }

    @PluginMethod public void state(PluginCall call) {
        if (!catalog.enabled() && NativePlaybackService.instance == null) {
            JSObject result = new JSObject();
            result.put("bookId", "");
            call.resolve(result);
            return;
        }
        withController(call, p -> call.resolve(snapshot()));
    }

    @PluginMethod public void saved(PluginCall call) {
        try { call.resolve(JSObject.fromJSONObject(catalog.position(call.getString("bookId", "")))); }
        catch (Exception error) { call.reject("Invalid position"); }
    }

    @PluginMethod public void forget(PluginCall call) {
        catalog.forget(call.getString("bookId", ""));
        call.resolve();
    }

    @PluginMethod public void loadBook(PluginCall call) {
        String id = call.getString("bookId", "");
        int index = call.getInt("trackIndex", 0);
        double seconds = call.getDouble("seconds", 0d);
        double rate = call.getDouble("speed", 1d);
        double volume = call.getDouble("volume", 1d);
        boolean play = Boolean.TRUE.equals(call.getBoolean("play", false));
        if (!catalog.enabled() || catalog.book(id) == null || index < 0 ||
            !Double.isFinite(seconds) || seconds < 0 || seconds > 1e8 ||
            !Double.isFinite(rate) || rate < .25 || rate > 4 || !Double.isFinite(volume)) {
            call.reject("Invalid playback request");
            return;
        }
        try { catalog.playlist(catalog.book(id)); }
        catch (Exception error) { call.reject("Book unavailable"); return; }
        catalog.saveRate(id, (float) rate);
        withController(call, p -> {
            catalog.allowExternal(true);
            p.pause();
            p.setMediaItem(new MediaItem.Builder().setMediaId(NativeBookCatalog.trackId(id, index)).build(),
                Math.round(seconds * 1000));
            p.setVolume((float) Math.max(0, Math.min(1, volume)));
            p.prepare();
            if (play) p.play();
            call.resolve();
        });
    }

    @PluginMethod public void command(PluginCall call) {
        String action = call.getString("action", "");
        double value = call.getDouble("value", 0d);
        int track = call.getInt("track", -1);
        if (!Double.isFinite(value)) { call.reject("Invalid value"); return; }
        withController(call, p -> {
            switch (action) {
                case "play":
                    if (p.getPlaybackState() == Player.STATE_ENDED) p.seekTo(0);
                    p.play(); break;
                case "pause": p.pause(); break;
                case "clear":
                    catalog.allowExternal(false);
                    if (NativePlaybackService.instance != null) NativePlaybackService.instance.setSleep(null);
                    p.pause(); p.stop(); p.clearMediaItems(); break;
                case "seek":
                    if (value < 0 || value > 1e8 || track >= p.getMediaItemCount()) throw new IllegalArgumentException();
                    if (track >= 0) p.seekTo(track, Math.round(value * 1000));
                    else p.seekTo(Math.round(value * 1000));
                    break;
                case "speed":
                    if (value < .25 || value > 4) throw new IllegalArgumentException();
                    p.setPlaybackSpeed((float) value);
                    MediaItem item = p.getCurrentMediaItem();
                    if (item != null) catalog.saveRate(NativeBookCatalog.sourceId(item.mediaId), (float) value);
                    break;
                case "volume": p.setVolume((float) Math.max(0, Math.min(1, value))); break;
                case "retry": p.prepare(); p.play(); break;
                case "sleep":
                    if (value < -2 || value > 1440 || value != Math.floor(value)) throw new IllegalArgumentException();
                    if (NativePlaybackService.instance != null) NativePlaybackService.instance.setSleep(value == -2 ? null : (int) value);
                    break;
                default: throw new IllegalArgumentException();
            }
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        main.removeCallbacksAndMessages(null);
        if (connection != null) MediaController.releaseFuture(connection);
        controller = null;
        connection = null;
    }
}
