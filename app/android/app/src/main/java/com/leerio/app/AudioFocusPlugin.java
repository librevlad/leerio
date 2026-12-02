package com.leerio.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Speech playback pauses rather than ducking. Never resumes after a permanent interruption. */
@CapacitorPlugin(name = "LeerioAudioFocus")
public class AudioFocusPlugin extends Plugin {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private AudioManager manager;
    private AudioManager.OnAudioFocusChangeListener listener;
    private AudioFocusRequest activeRequest;
    private int activeToken = -1;
    private boolean registered;

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) emit(activeToken, "noisy");
        }
    };

    @Override public void load() {
        manager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        ContextCompat.registerReceiver(getContext(), noisy,
            new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED);
        registered = true;
    }

    @PluginMethod public void request(PluginCall call) {
        final int token = call.getInt("token", -1);
        handler.post(() -> {
            abandon();
            int result = AudioManager.AUDIOFOCUS_REQUEST_FAILED;
            if (manager != null && token >= 0) {
                activeToken = token;
                listener = change -> handler.post(() -> changed(token, change));
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        activeRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                            .setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                            .setWillPauseWhenDucked(true)
                            .setOnAudioFocusChangeListener(listener, handler)
                            .build();
                        result = manager.requestAudioFocus(activeRequest);
                    } else {
                        result = manager.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
                    }
                } catch (RuntimeException ignored) {
                    result = AudioManager.AUDIOFOCUS_REQUEST_FAILED;
                }
            }
            boolean granted = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            if (!granted) abandon();
            JSObject response = new JSObject();
            response.put("granted", granted);
            call.resolve(response);
        });
    }

    private void changed(int token, int change) {
        if (token != activeToken) return;
        switch (change) {
            case AudioManager.AUDIOFOCUS_LOSS:
                emit(token, "loss");
                abandon();
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:
                emit(token, "transient");
                break;
            case AudioManager.AUDIOFOCUS_GAIN:
                emit(token, "gain");
                break;
            default:
                break;
        }
    }

    private void emit(int token, String kind) {
        JSObject event = new JSObject();
        event.put("token", token);
        event.put("kind", kind);
        notifyListeners("interruption", event);
    }

    @PluginMethod public void release(PluginCall call) {
        handler.post(() -> {
            abandon();
            call.resolve();
        });
    }

    private void abandon() {
        activeToken = -1;
        try {
            if (manager != null && listener != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && activeRequest != null) {
                    manager.abandonAudioFocusRequest(activeRequest);
                } else {
                    manager.abandonAudioFocus(listener);
                }
            }
        } catch (RuntimeException ignored) {
            // Device audio service can disappear while the activity is closing.
        }
        listener = null;
        activeRequest = null;
    }

    @Override protected void handleOnDestroy() {
        handler.post(this::abandon);
        if (registered) {
            getContext().unregisterReceiver(noisy);
            registered = false;
        }
        super.handleOnDestroy();
    }
}
