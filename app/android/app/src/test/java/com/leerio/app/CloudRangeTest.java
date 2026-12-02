package com.leerio.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class CloudRangeTest {
    @Test public void acceptsOnlyExactRemainder() {
        assertTrue(CloudRange.matches("bytes 10-99/100", 10, 100));
        assertFalse(CloudRange.matches("bytes 9-99/100", 10, 100));
        assertFalse(CloudRange.matches("bytes 10-98/100", 10, 100));
        assertFalse(CloudRange.matches("bytes 10-99/101", 10, 100));
        assertFalse(CloudRange.matches("bytes 10-99/*", 10, 100));
        assertFalse(CloudRange.matches("bytes 10-999999999999999999999/100", 10, 100));
    }

    @Test public void requiresStrongValidator() {
        assertTrue(CloudRange.strongEtag("\"object-v1\""));
        assertFalse(CloudRange.strongEtag("W/\"object-v1\""));
        assertFalse(CloudRange.strongEtag(null));
        assertFalse(CloudRange.strongEtag("\"bad\nheader\""));
    }
}
