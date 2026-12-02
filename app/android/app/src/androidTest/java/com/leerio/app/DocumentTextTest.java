package com.leerio.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assume.assumeTrue;

import android.graphics.Paint;
import android.graphics.pdf.PdfDocument;
import android.os.Build;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class DocumentTextTest {
    @Test
    public void readsTextAndReportsBlankPagesWithoutInventingWords() throws Exception {
        assumeTrue(Build.VERSION.SDK_INT >= 35);
        File file = File.createTempFile("pdf-test", ".pdf",
            InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir());
        try {
            PdfDocument pdf = new PdfDocument();
            try (FileOutputStream out = new FileOutputStream(file)) {
                PdfDocument.Page page = pdf.startPage(new PdfDocument.PageInfo.Builder(400, 500, 1).create());
                Paint paint = new Paint();
                paint.setTextSize(18);
                page.getCanvas().drawText("Leerio text layer", 20, 40, paint);
                pdf.finishPage(page);
                pdf.finishPage(pdf.startPage(new PdfDocument.PageInfo.Builder(400, 500, 2).create()));
                pdf.writeTo(out);
            } finally {
                pdf.close();
            }
            JSObject data = DocumentTextPlugin.extract(file);
            assertEquals(2, data.getInt("pageCount"));
            assertEquals(1, data.getInt("emptyPages"));
            assertTrue(data.getJSONArray("pages").getString(0).contains("Leerio text layer"));
            assertEquals("", data.getJSONArray("pages").getString(1));
        } finally {
            file.delete();
        }
    }
}
