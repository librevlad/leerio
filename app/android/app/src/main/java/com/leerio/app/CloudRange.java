package com.leerio.app;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Pure HTTP range validation, usable in JVM tests on every supported Android API. */
final class CloudRange {
    private static final Pattern CONTENT_RANGE = Pattern.compile("bytes ([0-9]+)-([0-9]+)/([0-9]+)");

    private CloudRange() {}

    static boolean strongEtag(String value) {
        return value != null && value.length() >= 2 && value.length() <= 1024
            && value.startsWith("\"") && value.endsWith("\"")
            && value.indexOf('\r') < 0 && value.indexOf('\n') < 0;
    }

    static String resumeKey(String address, long size, String hash) throws NoSuchAlgorithmException {
        String evidence = resourceAddress(address) + "\n" + size + "\n" + (hash == null ? "" : hash.toLowerCase(Locale.ROOT));
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(evidence.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder(64);
        for (byte value : digest) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }

    /** SigV4 changes on every retry; exclude only authentication parameters, not object version or representation. */
    static String resourceAddress(String address) {
        try {
            URI uri = URI.create(address);
            String query = uri.getRawQuery();
            if (query == null) return address;
            String[] parameters = query.split("&", -1);
            boolean signed = false;
            for (String parameter : parameters) {
                if (parameter.equals("X-Amz-Algorithm=AWS4-HMAC-SHA256")) signed = true;
            }
            if (!signed || !"https".equals(uri.getScheme())) return address;
            List<String> retained = new ArrayList<>();
            for (String parameter : parameters) {
                String name = parameter.split("=", 2)[0];
                switch (name) {
                    case "X-Amz-Algorithm":
                    case "X-Amz-Credential":
                    case "X-Amz-Date":
                    case "X-Amz-Expires":
                    case "X-Amz-SignedHeaders":
                    case "X-Amz-Security-Token":
                    case "X-Amz-Signature":
                        break;
                    default:
                        retained.add(parameter);
                }
            }
            return uri.getScheme() + "://" + uri.getRawAuthority() + uri.getRawPath()
                + (retained.isEmpty() ? "" : "?" + String.join("&", retained));
        } catch (IllegalArgumentException error) {
            return address;
        }
    }

    static String validator(String stored, String key) {
        if (stored == null || !stored.startsWith(key + "\n")) return null;
        String etag = stored.substring(key.length() + 1);
        return strongEtag(etag) ? etag : null;
    }

    static boolean matches(String value, long start, long size) {
        if (value == null || start < 0 || size <= start) return false;
        Matcher matcher = CONTENT_RANGE.matcher(value);
        if (!matcher.matches()) return false;
        try {
            return Long.parseLong(matcher.group(1)) == start
                && Long.parseLong(matcher.group(2)) == size - 1
                && Long.parseLong(matcher.group(3)) == size;
        } catch (NumberFormatException e) {
            return false;
        }
    }
}
