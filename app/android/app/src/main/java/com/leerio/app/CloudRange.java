package com.leerio.app;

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
