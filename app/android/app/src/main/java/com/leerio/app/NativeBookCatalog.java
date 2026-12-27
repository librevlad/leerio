package com.leerio.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Environment;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Only explicitly imported local audiobooks are exposed through the native session. */
final class NativeBookCatalog {
    static final String ROOT = "leerio-library";
    /** Comes with the app: something to listen to in a car before any book was added. See leerio_guest/ATTRIBUTION.md */
    static final String GUEST = "guest:tell-tale-heart";
    private static final String GUEST_ASSET = "leerio_guest/tell-tale-heart.ogg";
    private static final int MAX_JSON = 4 * 1024 * 1024;
    private final SharedPreferences prefs;

    NativeBookCatalog(Context context) {
        prefs = context.getSharedPreferences("leerio_native_player", Context.MODE_PRIVATE);
    }

    boolean enabled() { return prefs.getBoolean("enabled", false); }
    void enable(boolean enabled) { prefs.edit().putBoolean("enabled", enabled).apply(); }
    boolean externalAllowed() { return enabled() && prefs.getBoolean("external", true); }
    /** Without the player of the app there is nothing private here */
    boolean carAllowed() { return !enabled() || externalAllowed(); }
    void allowExternal(boolean allowed) { prefs.edit().putBoolean("external", allowed).apply(); }

    JSONObject books() {
        try { return new JSONObject(prefs.getString("books", "{}")); }
        catch (JSONException e) { return new JSONObject(); }
    }

    void publish(JSONObject books) throws JSONException {
        String json = books.toString();
        if (json.length() > MAX_JSON || books.length() > 5000) throw new JSONException("Library too large");
        int total = 0;
        java.util.Iterator<String> ids = books.keys();
        while (ids.hasNext()) {
            String id = ids.next();
            JSONObject book = books.getJSONObject(id);
            if (!id.startsWith("fs:") || id.length() > 4096 || !id.equals(book.getString("id"))) {
                throw new JSONException("Invalid book");
            }
            JSONArray tracks = book.getJSONArray("tracks");
            total += tracks.length();
            if (total > 50_000 || tracks.length() == 0) throw new JSONException("Invalid tracks");
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject track = tracks.getJSONObject(i);
                if (!safeRelative(track.getString("path"))) throw new JSONException("Invalid audio path");
            }
        }
        prefs.edit().putString("books", json).apply();
        java.util.Iterator<String> published = books.keys();
        while (published.hasNext()) {
            String id = published.next();
            JSONObject position = books.getJSONObject(id).optJSONObject("position");
            if (position != null && position.optLong("updated") > 0) {
                savePosition(id, position.optInt("track", -1), position.optLong("ms", -1), position.optLong("updated"));
            }
        }
    }

    static boolean safeRelative(String path) {
        if (path == null || path.length() > 4096 || path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0) return false;
        if (!(path.startsWith("Audiobooks/") || path.startsWith("Download/") || path.startsWith("Music/"))) return false;
        for (String part : path.split("/", -1)) {
            if (part.isEmpty() || part.equals(".") || part.equals("..")) return false;
        }
        return path.toLowerCase(Locale.ROOT).matches(".*(mp3|\\.(m4a|m4b|aac|ogg|opus|flac|wav))$");
    }

    static File resolve(File storage, String path) throws IOException {
        if (!safeRelative(path)) throw new IOException("Invalid audio path");
        File canonical = new File(storage, path).getCanonicalFile();
        String root = path.substring(0, path.indexOf('/'));
        File allowed = new File(storage, root).getCanonicalFile();
        if (!allowed.equals(new File(storage.getCanonicalFile(), root)) ||
            !canonical.getPath().startsWith(allowed.getPath() + File.separator) ||
            !canonical.isFile()) throw new IOException("Unavailable audio");
        return canonical;
    }

    static String bookId(String id) { return "book:" + Uri.encode(id); }
    static String trackId(String id, int index) { return "track:" + Uri.encode(id) + ":" + index; }

    static String sourceId(String mediaId) {
        if (mediaId.startsWith("book:")) return Uri.decode(mediaId.substring(5));
        if (mediaId.startsWith("track:") && mediaId.lastIndexOf(':') > 6) {
            return Uri.decode(mediaId.substring(6, mediaId.lastIndexOf(':')));
        }
        return "";
    }

    static int trackIndex(String mediaId) {
        if (!mediaId.startsWith("track:")) return -1;
        try { return Integer.parseInt(mediaId.substring(mediaId.lastIndexOf(':') + 1)); }
        catch (NumberFormatException e) { return -1; }
    }

    JSONObject book(String id) {
        if (!GUEST.equals(id)) return books().optJSONObject(id);
        try {
            JSONObject track = new JSONObject().put("title", "The Tell-Tale Heart");
            return new JSONObject().put("id", GUEST).put("title", "The Tell-Tale Heart")
                .put("author", "Edgar Allan Poe · MAX Acca").put("tracks", new JSONArray().put(track));
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    /** What is on the shelf: the listener's own books, and the guest one while there are none */
    private List<JSONObject> shelf() throws JSONException {
        List<JSONObject> result = new ArrayList<>();
        JSONObject all = enabled() ? books() : new JSONObject();
        java.util.Iterator<String> ids = all.keys();
        while (ids.hasNext()) result.add(all.getJSONObject(ids.next()));
        if (result.isEmpty()) result.add(book(GUEST));
        return result;
    }

    MediaItem root() {
        return new MediaItem.Builder().setMediaId(ROOT).setMediaMetadata(
            new MediaMetadata.Builder().setTitle("Leerio").setIsBrowsable(true).setIsPlayable(false).build()
        ).build();
    }

    MediaItem bookItem(JSONObject book) {
        return new MediaItem.Builder().setMediaId(bookId(book.optString("id"))).setMediaMetadata(
            new MediaMetadata.Builder().setTitle(book.optString("title")).setArtist(book.optString("author"))
                .setDescription(GUEST.equals(book.optString("id")) ? "CC BY-SA 3.0, Wikimedia Commons" : null)
                .setIsBrowsable(!GUEST.equals(book.optString("id"))).setIsPlayable(true).build()
        ).build();
    }

    MediaItem chapter(JSONObject book, int index, boolean playableUri) throws IOException, JSONException {
        JSONObject track = book.getJSONArray("tracks").getJSONObject(index);
        MediaItem.Builder builder = new MediaItem.Builder().setMediaId(trackId(book.getString("id"), index))
            .setMediaMetadata(new MediaMetadata.Builder()
                .setTitle(track.optString("title", track.optString("filename")))
                .setAlbumTitle(book.optString("title"))
                .setArtist(book.optString("author")).setIsBrowsable(false).setIsPlayable(true).build());
        if (playableUri) builder.setUri(GUEST.equals(book.getString("id")) ? Uri.parse("asset:///" + GUEST_ASSET)
            : Uri.fromFile(resolve(Environment.getExternalStorageDirectory(), track.getString("path"))));
        return builder.build();
    }

    List<MediaItem> children(String parent) throws JSONException, IOException {
        List<MediaItem> result = new ArrayList<>();
        if (ROOT.equals(parent)) {
            for (JSONObject book : shelf()) result.add(bookItem(book));
            result.sort((a, b) -> String.valueOf(a.mediaMetadata.title).compareToIgnoreCase(String.valueOf(b.mediaMetadata.title)));
        } else if (parent.startsWith("book:")) {
            JSONObject book = book(sourceId(parent));
            if (book != null) for (int i = 0; i < book.getJSONArray("tracks").length(); i++) {
                result.add(chapter(book, i, false));
            }
        }
        return result;
    }

    static boolean searchMatches(String query, String title, String author) {
        String normalized = java.text.Normalizer.normalize(query == null ? "" : query, java.text.Normalizer.Form.NFKC)
            .toLowerCase(Locale.ROOT).trim();
        if (normalized.isEmpty() || normalized.length() > 512) return false;
        String haystack = java.text.Normalizer.normalize(title + " " + author, java.text.Normalizer.Form.NFKC)
            .toLowerCase(Locale.ROOT);
        for (String word : normalized.split("\\s+")) if (!haystack.contains(word)) return false;
        return true;
    }

    List<MediaItem> search(String query) throws JSONException {
        List<MediaItem> result = new ArrayList<>();
        for (JSONObject book : shelf()) {
            if (searchMatches(query, book.optString("title"), book.optString("author"))) {
                result.add(bookItem(book));
            }
        }
        result.sort((a, b) -> a.mediaId.compareTo(b.mediaId));
        return result;
    }

    List<MediaItem> playlist(JSONObject book) throws JSONException, IOException {
        List<MediaItem> items = new ArrayList<>();
        for (int i = 0; i < book.getJSONArray("tracks").length(); i++) items.add(chapter(book, i, true));
        return items;
    }

    JSONObject position(String id) {
        try { return new JSONObject(prefs.getString("pos:" + id, "{}")); }
        catch (JSONException e) { return new JSONObject(); }
    }

    void savePosition(String id, int track, long ms, long updated) {
        if (id.isEmpty() || track < 0 || ms < 0) return;
        JSONObject old = position(id);
        if (old.optInt("track", -1) == track && old.optLong("ms", -1) == ms) return;
        if (old.optLong("updated") > updated) return;
        try {
            JSONObject data = new JSONObject().put("track", track).put("ms", ms).put("updated", updated);
            prefs.edit().putString("pos:" + id, data.toString()).apply();
        } catch (JSONException ignored) {}
    }

    /** The place and the speed of a book; of every one, when another person has come */
    void forget(String id) {
        SharedPreferences.Editor editor = prefs.edit();
        for (String key : prefs.getAll().keySet()) {
            boolean own = key.startsWith("pos:") || key.startsWith("rate:");
            if (own && (id.isEmpty() || id.equals(key.substring(key.indexOf(':') + 1)))) editor.remove(key);
        }
        editor.apply();
    }

    void saveRate(String id, float rate) {
        if (!id.isEmpty() && Float.isFinite(rate) && rate >= 0.25f && rate <= 4f) {
            prefs.edit().putFloat("rate:" + id, rate).apply();
        }
    }

    float rate(String id) {
        JSONObject book = book(id);
        float fallback = book == null ? 1f : (float) book.optDouble("rate", 1.0);
        float rate = prefs.getFloat("rate:" + id, fallback);
        return Float.isFinite(rate) && rate >= 0.25f && rate <= 4f ? rate : 1f;
    }
}
