package com.leerio.app;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/** What a narration that goes on finds on the disk of the chapters it has written. */
final class ChapterFiles {

    private ChapterFiles() {}

    /**
     * Chapters still to narrate: those whose file is gone, then the ones never written.
     * A file the listener has changed is there and stays as they made it.
     */
    static List<Integer> toNarrate(File root, List<String> written, int total) {
        List<Integer> left = new ArrayList<>();
        for (int i = 0; i < total; i++) {
            if (i >= written.size() || !new File(root, written.get(i)).isFile()) left.add(i);
        }
        return left;
    }

    /** False also when one of them is not there or may not be read */
    static boolean sameContent(File a, File b) {
        if (!a.isFile() || !b.isFile() || a.length() == 0 || a.length() != b.length()) return false;
        try (
            InputStream x = new BufferedInputStream(new FileInputStream(a), 65536);
            InputStream y = new BufferedInputStream(new FileInputStream(b), 65536)
        ) {
            int n;
            do {
                n = x.read();
                if (n != y.read()) return false;
            } while (n != -1);
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    /** "01 A.m4a" → "01 A (2).m4a" when a file of that name is already there */
    static String freeName(File dir, String name) {
        int dot = name.lastIndexOf('.');
        String candidate = name;
        for (int n = 2; new File(dir, candidate).exists(); n++) {
            candidate = name.substring(0, dot) + " (" + n + ")" + name.substring(dot);
        }
        return candidate;
    }
}
