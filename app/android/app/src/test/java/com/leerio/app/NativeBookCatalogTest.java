package com.leerio.app;

import static org.junit.Assert.*;
import org.junit.Test;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.FileSystemException;
import java.util.Locale;

public class NativeBookCatalogTest {
    @Test public void acceptsOnlyKnownAudioRootsAndExtensions() {
        assertTrue(NativeBookCatalog.safeRelative("Audiobooks/Book/01.m4b"));
        assertTrue(NativeBookCatalog.safeRelative("Music/Book/01.MP3"));
        assertFalse(NativeBookCatalog.safeRelative("Audiobooks/Book/Chaptermp3"));
        assertFalse(NativeBookCatalog.safeRelative("Audiobooks/../private.mp3"));
        assertFalse(NativeBookCatalog.safeRelative("Audiobooks/Book/.leerio-part"));
        assertFalse(NativeBookCatalog.safeRelative("/data/private.mp3"));
        assertFalse(NativeBookCatalog.safeRelative("Download\\book.mp3"));
    }

    @Test public void resolvesExistingFileButNotSymlinkEscape() throws Exception {
        File root = Files.createTempDirectory("leerio-root").toFile();
        File allowed = new File(root, "Audiobooks");
        assertTrue(allowed.mkdir());
        File song = new File(allowed, "track.mp3");
        assertTrue(song.createNewFile());
        assertEquals(song.getCanonicalFile(), NativeBookCatalog.resolve(root, "Audiobooks/track.mp3"));
        File other = new File(root, "outside.mp3");
        assertTrue(other.createNewFile());
        try {
            Files.createSymbolicLink(new File(allowed, "bad.mp3").toPath(), other.toPath());
        } catch (FileSystemException error) {
            // Ordinary Windows accounts may lack SeCreateSymbolicLinkPrivilege.
            // Linux CI must still exercise the actual symlink escape.
            String reason = String.valueOf(error.getReason()).toLowerCase(Locale.ROOT);
            if (System.getProperty("os.name", "").startsWith("Windows") && reason.contains("privilege")) {
                org.junit.Assume.assumeNoException(error);
            }
            throw error;
        }
        try {
            NativeBookCatalog.resolve(root, "Audiobooks/bad.mp3");
            fail("escaped audio root");
        } catch (IOException expected) {}
    }
    @Test public void searchRequiresRealMatchingWords() {
        assertTrue(NativeBookCatalog.searchMatches("БРАЙАН времени", "Мастер времени", "Брайан Трейси"));
        assertFalse(NativeBookCatalog.searchMatches("missing", "Book", "Author"));
        assertFalse(NativeBookCatalog.searchMatches("", "Book", "Author"));
    }
}
