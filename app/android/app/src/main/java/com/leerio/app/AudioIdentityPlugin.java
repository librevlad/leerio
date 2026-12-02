package com.leerio.app;

import android.os.Environment;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Exact ordered audio content identity, computed off the WebView thread with bounded memory. */
@CapacitorPlugin(name = "AudioIdentity")
public class AudioIdentityPlugin extends Plugin {
    private static final int MAX_TRACKS = 10000;

    @PluginMethod
    public void fingerprint(PluginCall call) {
        JSArray paths = call.getArray("paths");
        if (paths == null || paths.length() == 0 || paths.length() > MAX_TRACKS) {
            call.reject("Invalid tracks");
            return;
        }
        new Thread(() -> {
            try {
                MessageDigest edition = MessageDigest.getInstance("SHA-256");
                JSArray stamps = new JSArray();
                byte[] buffer = new byte[256 * 1024];
                for (int i = 0; i < paths.length(); i++) {
                    String path = paths.getString(i);
                    File file = resolveAudio(path);
                    long size = file.length();
                    long modified = file.lastModified();
                    MessageDigest track = MessageDigest.getInstance("SHA-256");
                    try (FileInputStream in = new FileInputStream(file)) {
                        int n;
                        while ((n = in.read(buffer)) != -1) track.update(buffer, 0, n);
                    }
                    if (file.length() != size || file.lastModified() != modified) {
                        throw new IOException("File changed while reading");
                    }
                    // A fixed 32-byte digest for each track makes the concatenation unambiguous.
                    edition.update(track.digest());
                    stamps.put(new JSONObject().put("path", path).put("size", size).put("modified", modified));
                }
                JSObject response = new JSObject();
                response.put("id", "edition:" + hex(edition.digest()));
                response.put("files", stamps);
                call.resolve(response);
            } catch (Exception e) {
                call.reject("Unable to identify audio files", e);
            }
        }, "audio-identity").start();
    }

    @PluginMethod
    public void validate(PluginCall call) {
        JSArray files = call.getArray("files");
        new Thread(() -> {
            boolean valid = files != null && files.length() > 0 && files.length() <= MAX_TRACKS;
            try {
                if (valid) {
                    for (int i = 0; i < files.length(); i++) {
                        JSONObject entry = files.getJSONObject(i);
                        File file = resolveAudio(entry.getString("path"));
                        if (file.length() != entry.getLong("size") || file.lastModified() != entry.getLong("modified")) {
                            valid = false;
                            break;
                        }
                    }
                }
            } catch (Exception e) {
                valid = false;
            }
            JSObject result = new JSObject();
            result.put("valid", valid);
            call.resolve(result);
        }, "audio-identity-check").start();
    }

    private static File resolveAudio(String relative) throws IOException {
        File root = Environment.getExternalStorageDirectory().getCanonicalFile();
        File file = new File(root, relative).getCanonicalFile();
        String path = file.getPath();
        boolean allowed = false;
        for (String folder : new String[] {"Audiobooks", "Download", "Music"}) {
            String prefix = new File(root, folder).getPath() + File.separator;
            if (path.startsWith(prefix)) allowed = true;
        }
        if (!allowed || !file.isFile() || !file.canRead() || file.length() <= 0
            || !file.getName().toLowerCase(Locale.ROOT).matches(".*(\\.(m4a|m4b|ogg|opus|flac|wav)|mp3)$")) {
            throw new IOException("Invalid audio path");
        }
        return file;
    }

    private static String hex(byte[] digest) {
        StringBuilder out = new StringBuilder(digest.length * 2);
        for (byte b : digest) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return out.toString();
    }
}
