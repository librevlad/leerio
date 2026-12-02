package com.leerio.app;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.pdf.PdfRenderer;
import android.graphics.pdf.content.PdfPageTextContent;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Android's own PDF text layer, never a remote parser. No OCR or guessed text. */
@CapacitorPlugin(name = "DocumentText")
public class DocumentTextPlugin extends Plugin {
    private static final long MAX_BYTES = 64L * 1024 * 1024;
    private static final int MAX_PAGES = 2000;
    private static final int MAX_CHARS = 2_000_000;

    @PluginMethod
    public void available(PluginCall call) {
        JSObject result = new JSObject();
        result.put("pdf", Build.VERSION.SDK_INT >= 35);
        call.resolve(result);
    }

    @PluginMethod
    public void pickPdf(PluginCall call) {
        if (Build.VERSION.SDK_INT < 35) {
            call.reject("PDF text requires Android 15", "unsupported");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/pdf");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "pdfResult");
    }

    @ActivityCallback
    private void pdfResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }
        if (Build.VERSION.SDK_INT < 35) {
            call.reject("PDF text requires Android 15", "unsupported");
            return;
        }
        new Thread(() -> {
            File temp = null;
            try {
                String name = "PDF";
                try (Cursor cursor = getContext().getContentResolver().query(
                    uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null
                )) {
                    if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) {
                        name = cursor.getString(0);
                    }
                }
                // A private, bounded, seekable copy works even with a document provider pipe.
                temp = File.createTempFile("document-", ".pdf", getContext().getCacheDir());
                try (
                    InputStream in = getContext().getContentResolver().openInputStream(uri);
                    FileOutputStream out = new FileOutputStream(temp)
                ) {
                    if (in == null) throw new IOException("No document");
                    byte[] buffer = new byte[64 * 1024];
                    long total = 0;
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        total += n;
                        if (total > MAX_BYTES) throw new IOException("Document too large");
                        out.write(buffer, 0, n);
                    }
                }
                JSObject extracted = extract(temp);
                extracted.put("name", name);
                call.resolve(extracted);
            } catch (Exception error) {
                // Do not expose paths, provider URLs or text in logs.
                call.reject("PDF could not be read", "broken");
            } finally {
                if (temp != null) temp.delete();
            }
        }, "leerio-document").start();
    }

    @RequiresApi(35)
    static JSObject extract(File file) throws IOException {
        ParcelFileDescriptor fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        PdfRenderer renderer;
        try {
            renderer = new PdfRenderer(fd);
        } catch (RuntimeException | IOException error) {
            fd.close();
            throw error;
        }
        try (PdfRenderer document = renderer) {
            int count = document.getPageCount();
            if (count > MAX_PAGES) throw new IOException("Too many pages");
            JSArray pages = new JSArray();
            int chars = 0;
            int empty = 0;
            for (int i = 0; i < count; i++) {
                StringBuilder text = new StringBuilder();
                try (PdfRenderer.Page page = document.openPage(i)) {
                    for (PdfPageTextContent part : page.getTextContents()) {
                        String value = part.getText();
                        if (value == null || value.trim().isEmpty()) continue;
                        if (chars + value.length() + 1 > MAX_CHARS) throw new IOException("Too much text");
                        text.append(value).append('\n');
                        chars += value.length() + 1;
                    }
                }
                String value = text.toString().trim();
                if (value.isEmpty()) empty++;
                pages.put(value);
            }
            JSObject result = new JSObject();
            result.put("pages", pages);
            result.put("emptyPages", empty);
            result.put("pageCount", count);
            return result;
        }
    }
}
