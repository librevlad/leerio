package com.leerio.app;

import android.os.Environment;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import javax.net.ssl.HttpsURLConnection;

/** Bounded-memory HTTPS transfer with resumable partials and no replacement of existing books. */
@CapacitorPlugin(name = "CloudTransfer")
public class CloudTransferPlugin extends Plugin {
    private static final Object TRANSFER_LOCK = new Object();

    /** Calls come one by one: the newest download is the one on its way */
    private volatile Transfer latest;

    /** A download that can be stopped, also while it waits for the network */
    private static final class Transfer {
        private HttpsURLConnection connection;
        private boolean cancelled;

        synchronized void use(HttpsURLConnection opened) throws IOException {
            check();
            connection = opened;
        }

        synchronized void check() throws IOException {
            if (cancelled) throw new IOException("Cancelled");
        }

        synchronized HttpsURLConnection cancel() {
            cancelled = true;
            return connection;
        }
    }

    /** The cancelled download rejects when its file is closed. */
    @PluginMethod
    public void cancel(PluginCall call) {
        Transfer transfer = latest;
        HttpsURLConnection connection = transfer == null ? null : transfer.cancel();
        if (connection != null) new Thread(connection::disconnect, "leerio-cloud-cancel").start();
        call.resolve();
    }

    @PluginMethod
    public void download(PluginCall call) {
        Transfer transfer = new Transfer();
        latest = transfer;
        new Thread(() -> {
            try {
                synchronized (TRANSFER_LOCK) {
                    String path = call.getString("path", "");
                    long size = expectedSize(call);
                    String hash = call.getString("sha256");
                    validateHash(hash);
                    fetch(call.getString("url", ""), resolve(path), size, hash, transfer);
                }
                call.resolve();
            } catch (Exception e) {
                // Do not return exception messages: a URL may contain a signed storage credential.
                call.reject("Cloud transfer failed");
            }
        }, "leerio-cloud-transfer").start();
    }

    @PluginMethod
    public void verify(PluginCall call) {
        new Thread(() -> {
            boolean valid = false;
            try {
                String hash = call.getString("sha256");
                validateHash(hash);
                File file = resolve(call.getString("path", ""));
                valid = hash != null && file.isFile() && file.length() == expectedSize(call) && digestMatches(file, hash);
            } catch (Exception ignored) {
                // An unavailable or invalid file is never considered verified.
            }
            JSObject response = new JSObject();
            response.put("valid", valid);
            call.resolve(response);
        }, "leerio-cloud-verify").start();
    }

    private static long expectedSize(PluginCall call) throws IOException {
        Double value = call.getDouble("size");
        if (value == null || !Double.isFinite(value) || value <= 0 || value > 9007199254740991d
            || value != Math.floor(value)) throw new IOException("Invalid size");
        return value.longValue();
    }

    private static void validateHash(String hash) throws IOException {
        if (hash != null && !hash.matches("[a-fA-F0-9]{64}")) throw new IOException("Invalid digest");
    }

    private static File resolve(String path) throws IOException {
        File root = new File(Environment.getExternalStorageDirectory(), "Audiobooks").getCanonicalFile();
        if (!path.startsWith("Audiobooks/") || path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0) {
            throw new IOException("Invalid path");
        }
        File file = new File(Environment.getExternalStorageDirectory(), path).getCanonicalFile();
        if (!file.getPath().startsWith(root.getPath() + File.separator)
            || file.getName().endsWith(".leerio-part") || file.getName().endsWith(".leerio-etag")) {
            throw new IOException("Invalid destination");
        }
        return file;
    }

    private static File sibling(File file, String suffix) throws IOException {
        File result = new File(file.getPath() + suffix);
        if (!result.equals(result.getCanonicalFile())) throw new IOException("Unexpected symbolic link");
        return result;
    }

    private static String readValidator(File validator, String key) {
        try (FileInputStream in = new FileInputStream(validator); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] data = new byte[1152];
            int n = in.read(data);
            if (n < 1 || in.read() != -1) return null;
            out.write(data, 0, n);
            String value = new String(out.toByteArray(), StandardCharsets.UTF_8);
            return CloudRange.validator(value, key);
        } catch (IOException e) {
            return null;
        }
    }

    private static void writeValidator(File validator, String key, String value) throws IOException {
        try (FileOutputStream out = new FileOutputStream(validator, false)) {
            if (CloudRange.strongEtag(value)) out.write((key + "\n" + value).getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
    }

    private static boolean digestMatches(File file, String expected) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[128 * 1024];
            int count;
            while ((count = in.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        StringBuilder actual = new StringBuilder(64);
        for (byte b : digest.digest()) actual.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return actual.toString().equalsIgnoreCase(expected);
    }

    private static void fetch(String address, File destination, long size, String hash, Transfer transfer)
        throws Exception {
        URL url = new URL(address);
        if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null) throw new IOException("HTTPS required");
        if (destination.exists()) throw new IOException("Destination exists");
        File partial = sibling(destination, ".leerio-part");
        File validator = sibling(destination, ".leerio-etag");
        long offset = partial.isFile() ? partial.length() : 0;
        String key = CloudRange.resumeKey(address, size, hash);
        String previous = readValidator(validator, key);
        if (offset == size && hash != null && digestMatches(partial, hash)) {
            return;
        }
        if (offset <= 0 || offset >= size || !CloudRange.strongEtag(previous)) offset = 0;
        HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
        transfer.use(connection);
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        connection.setRequestProperty("Accept-Encoding", "identity");
        if (offset > 0) {
            connection.setRequestProperty("Range", "bytes=" + offset + "-");
            connection.setRequestProperty("If-Match", previous);
        }
        try {
            int status = connection.getResponseCode();
            transfer.check();
            String etag = connection.getHeaderField("ETag");
            if (status == 412 || status == 416) {
                // A changed object or invalid range invalidates the resume token. Retry starts fresh.
                writeValidator(validator, key, null);
                throw new IOException("Remote object changed");
            }
            if (status == 200) {
                offset = 0;
            } else if (status != 206 || offset == 0 || !previous.equals(etag)
                || !CloudRange.matches(connection.getHeaderField("Content-Range"), offset, size)) {
                throw new IOException("Unexpected range response");
            }
            String encoding = connection.getHeaderField("Content-Encoding");
            if (encoding != null && !"identity".equalsIgnoreCase(encoding)) throw new IOException("Encoded response");
            String length = connection.getHeaderField("Content-Length");
            if (length != null && Long.parseLong(length) != size - offset) throw new IOException("Unexpected length");
            try (RandomAccessFile output = new RandomAccessFile(partial, "rw")) {
                // Truncate and flush before recording the new validator: a kill cannot associate old bytes with a new ETag.
                if (offset == 0) {
                    output.setLength(0);
                    output.getFD().sync();
                    writeValidator(validator, key, etag);
                }
                output.seek(offset);
                try (InputStream in = connection.getInputStream()) {
                    byte[] buffer = new byte[128 * 1024];
                    long written = offset;
                    int count;
                    while ((count = in.read(buffer)) != -1) {
                        transfer.check();
                        if (count > size - written) throw new IOException("Response exceeds expected size");
                        output.write(buffer, 0, count);
                        written += count;
                    }
                    if (written != size) throw new IOException("Incomplete response");
                    output.getFD().sync();
                }
            }
            if (hash != null && !digestMatches(partial, hash)) {
                writeValidator(validator, key, null);
                throw new IOException("Content digest mismatch");
            }
            // The caller publishes the verified partial via the existing filesystem adapter.
        } finally {
            connection.disconnect();
        }
    }

}
