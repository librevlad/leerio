package com.leerio.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.List;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ChapterFilesTest {

    @Rule
    public TemporaryFolder disk = new TemporaryFolder();

    private File file(String name, int... bytes) throws IOException {
        File f = new File(disk.getRoot(), name);
        try (FileOutputStream out = new FileOutputStream(f)) {
            for (int b : bytes) out.write(b);
        }
        return f;
    }

    @Test
    public void deletedChapterIsNarratedAgainBeforeTheRest() throws IOException {
        file("01.m4a", 1);
        file("03.m4a", 3);
        List<String> written = List.of("01.m4a", "02.m4a", "03.m4a");
        assertEquals(List.of(1, 3, 4), ChapterFiles.toNarrate(disk.getRoot(), written, 5));
    }

    @Test
    public void nothingIsLeftWhenEveryFileIsThere() throws IOException {
        file("01.m4a", 1);
        assertEquals(List.of(), ChapterFiles.toNarrate(disk.getRoot(), List.of("01.m4a"), 1));
    }

    @Test
    public void onlyTheVeryCopyIsTakenForOurs() throws IOException {
        File made = file("chapter.m4a", 1, 2, 3);
        assertTrue(ChapterFiles.sameContent(made, file("copy.m4a", 1, 2, 3)));
        assertFalse(ChapterFiles.sameContent(made, file("other.m4a", 1, 2, 4)));
        assertFalse(ChapterFiles.sameContent(made, file("cut.m4a", 1, 2)));
        assertFalse(ChapterFiles.sameContent(made, new File(disk.getRoot(), "gone.m4a")));
        assertFalse(ChapterFiles.sameContent(file("empty1.m4a"), file("empty2.m4a")));
    }

    @Test
    public void takenNameGetsTheNextNumber() throws IOException {
        assertEquals("01 A.m4a", ChapterFiles.freeName(disk.getRoot(), "01 A.m4a"));
        file("01 A.m4a", 1);
        file("01 A (2).m4a", 1);
        assertEquals("01 A (3).m4a", ChapterFiles.freeName(disk.getRoot(), "01 A.m4a"));
    }
}
