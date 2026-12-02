package com.leerio.app;

import java.nio.charset.StandardCharsets;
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
        String evidence = address + "\n" + size + "\n" + (hash == null ? "" : hash.toLowerCase(Locale.ROOT));
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(evidence.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder(64);
        for (byte value : digest) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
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
