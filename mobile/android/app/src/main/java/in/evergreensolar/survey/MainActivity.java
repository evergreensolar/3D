package in.evergreensolar.survey;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.widget.Toast;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * The site-survey app: the portal's survey pages (/survey-app) in a full-screen web view, with the phone's camera,
 * gallery and GPS, and an upload that keeps going when the app is in the background (UploadService).
 * Only the portal's own pages open inside; any other link (call, WhatsApp, maps) opens in its own app.
 */
public class MainActivity extends Activity {
    private static final int REQ_FILE = 11, REQ_PERMS = 12, REQ_GEO = 13;
    private WebView web;
    private ValueCallback<Uri[]> pendingFiles;
    private Uri cameraUri;
    private String geoOrigin;
    private GeolocationPermissions.Callback geoCallback;
    private String portalHost;
    /** The page now open (kept here because the page's bridge calls cannot ask the web view from their thread). */
    private volatile String pageUrl;
    /**
     * What the open file chooser is for, kept on disk: when the phone closes the app while the camera is open
     * (it needs the memory), the photo still reaches the right slot once the app is back.
     */
    private SharedPreferences picks;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        portalHost = Uri.parse(BuildConfig.PORTAL_URL).getHost();
        picks = getSharedPreferences("pick", MODE_PRIVATE);
        new Thread(() -> Shrink.tidy(getApplicationContext())).start();
        makeWeb();
        askPermissions();
        if (state != null) web.restoreState(state);
        else web.loadUrl(BuildConfig.PORTAL_URL + "/survey-app");
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void makeWeb() {
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " EvergreenSurveyApp/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        // the page tells the app when something is still being sent, so the upload survives the background
        web.addJavascriptInterface(new Bridge(), "EvergreenApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("https".equals(u.getScheme()) && portalHost != null && portalHost.equalsIgnoreCase(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (ActivityNotFoundException ignored) { }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) { pageUrl = url; }

            @Override
            public void onPageFinished(WebView view, String url) { pageUrl = url; }

            /**
             * The page's own process ran out of memory (or was stopped by the phone). Without this the whole app
             * closes; now the page simply opens again, on the survey and step that were open (it remembers them).
             */
            @android.annotation.TargetApi(26)
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view != web) { view.destroy(); return true; }
                pendingFiles = null;
                web.destroy();
                web = null;
                makeWeb();
                web.loadUrl(BuildConfig.PORTAL_URL + "/survey-app");
                Toast.makeText(MainActivity.this, "আবার খোলা হলো · Reopened", Toast.LENGTH_SHORT).show();
                return true;
            }
        });
        web.setWebChromeClient(new Chrome());
    }

    private boolean ours(String origin) {
        if (origin == null) return false;
        Uri u = Uri.parse(origin);
        return "https".equals(u.getScheme()) && portalHost != null && portalHost.equalsIgnoreCase(u.getHost());
    }

    private void askPermissions() {
        if (Build.VERSION.SDK_INT < 23) return;
        List<String> want = new ArrayList<>();
        want.add(Manifest.permission.CAMERA);
        want.add(Manifest.permission.ACCESS_FINE_LOCATION);
        want.add(Manifest.permission.ACCESS_COARSE_LOCATION); // Android 12+ ignores a request for fine location alone
        if (Build.VERSION.SDK_INT >= 33) want.add(Manifest.permission.POST_NOTIFICATIONS);
        List<String> ask = new ArrayList<>();
        for (String p : want) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) ask.add(p);
        if (!ask.isEmpty()) requestPermissions(ask.toArray(new String[0]), REQ_PERMS);
    }

    private boolean granted(String p) {
        return Build.VERSION.SDK_INT < 23 || checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(null);
            pendingFiles = callback;
            cameraUri = null;
            boolean image = false, video = false;
            List<String> types = new ArrayList<>();
            for (String t : params.getAcceptTypes()) {
                if (t == null || t.trim().isEmpty()) continue;
                for (String one : t.split(",")) {
                    String x = one.trim();
                    if (x.isEmpty()) continue;
                    types.add(x);
                    if (x.startsWith("image")) image = true;
                    if (x.startsWith("video")) video = true;
                }
            }
            if (types.isEmpty()) { image = true; types.add("*/*"); }
            List<Intent> cams = new ArrayList<>();
            if (granted(Manifest.permission.CAMERA)) {
                if (video) {
                    Intent v = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
                    cameraUri = newMedia(true);
                    if (cameraUri != null) v.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                    v.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    cams.add(v);
                } else if (image) {
                    Intent c = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    cameraUri = newMedia(false);
                    if (cameraUri != null) { c.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri); c.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION); cams.add(c); }
                }
            }
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType(types.size() == 1 ? types.get(0) : "*/*");
            if (types.size() > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            Intent chooser;
            picks.edit().putString("camera", cameraUri == null ? null : cameraUri.toString()).putBoolean("video", video).commit();
            if (params.isCaptureEnabled() && cams.size() == 1) chooser = cams.get(0); // the page asked for the camera
            else {
                chooser = Intent.createChooser(pick, video ? "ভিডিও · Video" : "ছবি · Photo");
                if (!cams.isEmpty()) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, cams.toArray(new Intent[0]));
            }
            try {
                startActivityForResult(chooser, REQ_FILE);
            } catch (ActivityNotFoundException e) {
                try { startActivityForResult(pick, REQ_FILE); } catch (ActivityNotFoundException e2) { pendingFiles.onReceiveValue(null); pendingFiles = null; return false; }
            }
            return true;
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (!ours(origin)) { callback.invoke(origin, false, false); return; }
            if (granted(Manifest.permission.ACCESS_FINE_LOCATION)) { callback.invoke(origin, true, false); return; }
            geoOrigin = origin; geoCallback = callback;
            if (Build.VERSION.SDK_INT >= 23) requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_GEO);
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            // the pages use no microphone / camera stream; refuse anything asked for
            request.deny();
        }
    }

    /** A new photo / video in the gallery (Pictures or Movies / Evergreen Survey) for the camera to write into. */
    private Uri newMedia(boolean video) {
        try {
            ContentValues v = new ContentValues();
            String name = "survey_" + System.currentTimeMillis() + (video ? ".mp4" : ".jpg");
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, video ? "video/mp4" : "image/jpeg");
            if (Build.VERSION.SDK_INT >= 29) v.put(MediaStore.MediaColumns.RELATIVE_PATH, (video ? "Movies" : "Pictures") + "/Evergreen Survey");
            return getContentResolver().insert(video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        if (req != REQ_FILE) { super.onActivityResult(req, result, data); return; }
        // after the phone closed the app while the camera was open, these come back from disk
        Uri camera = cameraUri;
        if (camera == null && picks.getString("camera", null) != null) camera = Uri.parse(picks.getString("camera", null));
        boolean video = picks.getBoolean("video", false);
        String key = picks.getString("key", null);
        picks.edit().remove("camera").remove("video").remove("key").commit();
        final ValueCallback<Uri[]> callback = pendingFiles;
        pendingFiles = null;
        cameraUri = null;

        Uri got = null;
        if (result == RESULT_OK) {
            if (data != null && data.getClipData() != null && data.getClipData().getItemCount() > 0) got = data.getClipData().getItemAt(0).getUri();
            else if (data != null && data.getData() != null) got = data.getData();
            else if (camera != null) got = camera;
        }
        if (got == null || (camera != null && !camera.equals(got))) {
            // the camera's empty gallery entry is not needed
            if (camera != null) try { getContentResolver().delete(camera, null, null); } catch (Exception ignored) { }
        }
        if (got == null) { if (callback != null) callback.onReceiveValue(null); return; }

        final Uri src = got;
        final boolean fromCamera = camera != null && camera.equals(got);
        final boolean isVideo = video || isVideo(src);
        // decoding and shrinking a photo takes a moment: not on the screen's thread
        new Thread(() -> {
            Uri out = src;
            boolean broken = false;
            if (!isVideo) {
                if (fromCamera) Shrink.waitForFile(getContentResolver(), src);
                File small = Shrink.photo(getApplicationContext(), src);
                if (small != null) out = ShotProvider.uriFor(small);
                else if (fromCamera) broken = true; // a camera picture we cannot read: better to say so than keep it
            } else if (fromCamera) Shrink.waitForFile(getContentResolver(), src);
            final Uri give = broken ? null : out;
            final boolean bad = broken;
            runOnUiThread(() -> {
                if (bad) Toast.makeText(this, "ছবিটা আসেনি, আবার তুলুন · The photo did not come through, take it again", Toast.LENGTH_LONG).show();
                if (callback != null) { callback.onReceiveValue(give == null ? null : new Uri[]{give}); return; }
                // the page that asked has gone (the app was closed and opened again): keep it for the page to take
                if (give == null || key == null) return;
                picks.edit().putString("pendingKey", key).putString("pendingUri", give.toString()).putBoolean("pendingVideo", isVideo).commit();
                if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('evergreen-pending'))", null);
            });
        }).start();
    }

    private boolean isVideo(Uri u) {
        try { String t = getContentResolver().getType(u); return t != null && t.startsWith("video/"); } catch (Exception e) { return false; }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        if (req == REQ_GEO && geoCallback != null) {
            boolean ok = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION);
            geoCallback.invoke(geoOrigin, ok, false);
            geoCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        // deliberately NOT web.onPause() / pauseTimers(): uploads go on in the background
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }

    /** Called by the survey page (components/survey/sender.tsx). */
    private class Bridge {
        @JavascriptInterface
        public void setUploading(boolean busy, String text) {
            runOnUiThread(() -> {
                if (web == null) return;
                String url = web.getUrl();
                if (url == null || !ours(url)) return;
                if (busy) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                Intent i = new Intent(MainActivity.this, UploadService.class);
                String line = text == null ? "" : text.length() > 120 ? text.substring(0, 120) : text;
                if (busy && UploadService.running) {
                    UploadService.update(MainActivity.this, line); // already running: only the text changes
                } else if (busy) {
                    i.putExtra("text", line);
                    try {
                        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
                    } catch (Exception ignored) { /* not allowed right now: the page keeps going while open */ }
                } else if (UploadService.running) {
                    stopService(i);
                }
            });
        }

        @JavascriptInterface
        public String version() { return BuildConfig.VERSION_NAME; }

        /** The page says which survey slot the next photo / video is for (formId:slot). */
        @JavascriptInterface
        public void picking(String key) {
            if (!ours(pageUrl) || key == null || !key.matches("[A-Za-z0-9_]{1,40}:[A-Z0-9_]{1,40}")) return;
            picks.edit().putString("key", key).commit();
        }

        /**
         * A photo taken while the app was closed by the phone, once: {key, name, type, data (base64)}; for a video
         * only {key, video: true} (it is in the gallery). "" when there is none.
         */
        @JavascriptInterface
        public String takePending() {
            if (!ours(pageUrl)) return "";
            String key = picks.getString("pendingKey", null), uri = picks.getString("pendingUri", null);
            boolean video = picks.getBoolean("pendingVideo", false);
            picks.edit().remove("pendingKey").remove("pendingUri").remove("pendingVideo").commit();
            if (key == null || uri == null) return "";
            try {
                JSONObject o = new JSONObject().put("key", key);
                Uri u = Uri.parse(uri);
                if (video || !ShotProvider.AUTHORITY.equals(u.getAuthority())) return o.put("video", true).toString();
                File f = new File(ShotProvider.dir(MainActivity.this), u.getLastPathSegment());
                if (!f.isFile() || f.length() > 12_000_000) return "";
                byte[] b = new byte[(int) f.length()];
                try (FileInputStream in = new FileInputStream(f)) { int n = 0; while (n < b.length) { int r = in.read(b, n, b.length - n); if (r < 0) break; n += r; } }
                return o.put("name", f.getName()).put("type", "image/jpeg").put("data", Base64.encodeToString(b, Base64.NO_WRAP)).toString();
            } catch (IOException | org.json.JSONException e) {
                return "";
            }
        }
    }
}
