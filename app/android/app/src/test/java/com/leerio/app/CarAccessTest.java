package com.leerio.app;

import static org.junit.Assert.*;
import org.junit.Test;

public class CarAccessTest {
    private static final String CAR = CarAccess.ANDROID_AUTO;

    @Test public void aCarSeesTheAppBeforeAnythingIsSetUpInIt() {
        assertTrue(CarAccess.allowed(false, true, CAR, false, true));
        assertFalse(CarAccess.allowed(false, true, "other", false, true));
    }

    @Test public void aNameIsNotEnough() {
        assertFalse(CarAccess.allowed(false, false, CAR, true, true));
        assertFalse(CarAccess.allowed(false, false, "other", true, true));
    }

    @Test public void theListenerWhoClosedTheLibraryIsLeftAlone() {
        assertFalse(CarAccess.allowed(false, true, CAR, false, false));
        assertTrue(CarAccess.allowed(true, false, "com.leerio.app", false, false));
    }
}
