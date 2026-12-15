package in.evergreensolar.survey;

import android.content.ContentResolver;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Makes a photo smaller here, in the app, before the survey page sees it: longest side 2560 px, JPEG 85, turned
 * the right way up. The picture is decoded already scaled down (inSampleSize), so a 50- or 108-megapixel camera
 * picture never fills the memory — decoding those in the web page is what closed the app.
 */
final class Shrink {
    static final int LONGEST = 2560;

    private Shrink() { }

    /** Waits (up to ~4 s) until the camera has finished writing the picture: its size is above zero and settles. */
    static void waitForFile(ContentResolver cr, Uri uri) {
        long last = -1;
        for (int i = 0; i < 20; i++) {
            long size = -1;
            try (ParcelFileDescriptor fd = cr.openFileDescriptor(uri, "r")) {
                if (fd != null) size = fd.getStatSize();
            } catch (Exception ignored) { }
            if (size > 4096 && size == last) return;
            last = size;
            try { Thread.sleep(200); } catch (InterruptedException e) { return; }
        }
    }

    /** The smaller copy in cache/shots, or null when the picture cannot be read. */
    static File photo(Context c, Uri src) {
        ContentResolver cr = c.getContentResolver();
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            try (InputStream in = cr.openInputStream(src)) { BitmapFactory.decodeStream(in, null, bounds); }
            int w = bounds.outWidth, h = bounds.outHeight;
            if (w <= 0 || h <= 0) return null;
            int sample = 1;
            while (Math.max(w, h) / (sample * 2) >= LONGEST) sample *= 2;
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inSampleSize = sample;
            Bitmap bmp;
            try (InputStream in = cr.openInputStream(src)) { bmp = BitmapFactory.decodeStream(in, null, o); }
            if (bmp == null) return null;
            int turn = 0;
            try (InputStream in = cr.openInputStream(src)) {
                if (in != null) {
                    int or = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                    turn = or == ExifInterface.ORIENTATION_ROTATE_90 ? 90 : or == ExifInterface.ORIENTATION_ROTATE_180 ? 180 : or == ExifInterface.ORIENTATION_ROTATE_270 ? 270 : 0;
                }
            } catch (Exception ignored) { }
            float k = Math.min(1f, LONGEST / (float) Math.max(bmp.getWidth(), bmp.getHeight()));
            Bitmap out = bmp;
            if (k < 1f || turn != 0) {
                Matrix m = new Matrix();
                m.postScale(k, k);
                if (turn != 0) m.postRotate(turn);
                out = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
                if (out != bmp) bmp.recycle();
            }
            File f = new File(ShotProvider.dir(c), "shot_" + System.currentTimeMillis() + ".jpg");
            try (FileOutputStream os = new FileOutputStream(f)) { out.compress(Bitmap.CompressFormat.JPEG, 85, os); }
            out.recycle();
            return f.length() > 2048 ? f : null;
        } catch (IOException | OutOfMemoryError | SecurityException e) {
            return null;
        }
    }

    /** Copies older than two days are no longer needed (the page keeps its own copy). */
    static void tidy(Context c) {
        File[] all = ShotProvider.dir(c).listFiles();
        if (all == null) return;
        long old = System.currentTimeMillis() - 2L * 24 * 3600 * 1000;
        for (File f : all) if (f.lastModified() < old) //noinspection ResultOfMethodCallIgnored
            f.delete();
    }
}
