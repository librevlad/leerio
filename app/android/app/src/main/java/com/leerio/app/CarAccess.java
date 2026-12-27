package com.leerio.app;

/** Who may see the library and play it from outside the app */
final class CarAccess {
    static final String ANDROID_AUTO = "com.google.android.projection.gearhead";

    private CarAccess() {}

    static boolean allowed(boolean own, boolean trusted, String pkg, boolean externalAllowed, boolean carAllowed) {
        return own || (trusted && (externalAllowed || (carAllowed && ANDROID_AUTO.equals(pkg))));
    }
}
