package studio.kiln;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.documentfile.provider.DocumentFile;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Base64;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The phone app is the desktop renderer (the same Three.js composer) inside a WebView.
 * The old GLES scene was a second implementation and is not what this activity runs.
 */
public final class MainActivity extends Activity {
    private static final int PICK_TREE = 21;
    private static final int PICK_FILES = 22;
    private static final int FILE_CHOOSER = 23;
    private static final String ORIGIN = "https://appassets.androidplatform.net";

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private final ConcurrentHashMap<String, Uri> opened = new ConcurrentHashMap<>();
    private final AtomicInteger ids = new AtomicInteger();
    private OutputStream saveStream;
    private String saveName = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            openComposer();
        } catch (Throwable err) {
            android.widget.TextView view = new android.widget.TextView(this);
            view.setText("Kiln could not open.\n\n" + err);
            view.setTextColor(0xFFEBE7E0);
            view.setBackgroundColor(0xFF0C0E12);
            view.setPadding(48, 96, 48, 48);
            view.setTextIsSelectable(true);
            setContentView(view);
        }
    }

    private void openComposer() {
        webView = new WebView(this);
        webView.setBackgroundColor(0xFF0C0E12);
        setContentView(webView);
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, insets) -> {
            androidx.core.graphics.Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setTextZoom(100);
        webView.setLongClickable(false);
        webView.setHapticFeedbackEnabled(false);
        webView.addJavascriptInterface(new Bridge(), "Kiln");

        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .setDomain("appassets.androidplatform.net")
                .addPathHandler("/assets/", new MimeAssets(this))
                .addPathHandler("/open/", new OpenHandler())
                .build();
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                view.evaluateJavascript(bridgeScript(), null);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                android.view.ViewParent parent = view.getParent();
                if (parent instanceof android.view.ViewGroup group) group.removeView(view);
                view.destroy();
                if (webView == view) webView = null;
                new android.os.Handler(android.os.Looper.getMainLooper()).post(MainActivity.this::openComposer);
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                try {
                    return assets.shouldInterceptRequest(request.getUrl());
                } catch (Throwable err) {
                    return null;
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER);
                } catch (Exception err) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(webView, bridgeScript(), Collections.singleton(ORIGIN));
            } catch (Throwable ignored) {
            }
        }
        webView.loadUrl(ORIGIN + "/assets/www/index.html");
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == FILE_CHOOSER) {
            ValueCallback<Uri[]> callback = fileCallback;
            fileCallback = null;
            if (callback != null) callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            return;
        }
        if (result != RESULT_OK || data == null) {
            resolve(null);
            return;
        }
        if (request == PICK_TREE) {
            Uri tree = data.getData();
            if (tree == null) {
                resolve(null);
                return;
            }
            try {
                getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {
            }
            final Uri chosen = tree;
            new Thread(() -> resolve(listTree(chosen)), "kiln-folder").start();
            return;
        }
        if (request == PICK_FILES) {
            new Thread(() -> resolve(listPicked(data)), "kiln-files").start();
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        closeSave();
        super.onDestroy();
    }

    private void resolve(JSONArray picks) {
        final String argument = picks == null ? "null" : picks.toString();
        if (webView == null) return;
        webView.post(() -> webView.evaluateJavascript("window.__kilnResolve && window.__kilnResolve(" + argument + ")", null));
    }

    private JSONArray listTree(Uri tree) {
        JSONArray out = new JSONArray();
        DocumentFile root = DocumentFile.fromTreeUri(this, tree);
        if (root != null) walk(root, "", out, 0);
        return out;
    }

    private void walk(DocumentFile dir, String prefix, JSONArray out, int depth) {
        if (depth > 6 || out.length() > 800) return;
        DocumentFile[] children = dir.listFiles();
        if (children == null) return;
        for (DocumentFile child : children) {
            String name = child.getName();
            if (name == null || name.startsWith(".")) continue;
            if (child.isDirectory()) {
                walk(child, prefix + name + "/", out, depth + 1);
                continue;
            }
            if (!wanted(name) || out.length() >= 800) continue;
            out.put(entry(name, prefix + name, child.getUri()));
        }
    }

    private JSONArray listPicked(Intent data) {
        JSONArray out = new JSONArray();
        if (data.getClipData() != null) {
            for (int i = 0; i < data.getClipData().getItemCount(); i += 1) {
                Uri uri = data.getClipData().getItemAt(i).getUri();
                String name = displayName(uri);
                if (wanted(name)) out.put(entry(name, name, uri));
            }
        } else if (data.getData() != null) {
            String name = displayName(data.getData());
            out.put(entry(name, name, data.getData()));
        }
        return out;
    }

    private JSONObject entry(String name, String relative, Uri uri) {
        String id = Integer.toHexString(ids.incrementAndGet());
        opened.put(id, uri);
        JSONObject item = new JSONObject();
        try {
            item.put("name", name);
            item.put("relativePath", relative);
            item.put("url", ORIGIN + "/open/" + id);
        } catch (Exception ignored) {
        }
        return item;
    }

    private String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null && !name.isEmpty()) return name;
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        return last == null || last.isEmpty() ? "scan" : last;
    }

    private static boolean wanted(String name) {
        String lower = name.toLowerCase(Locale.US);
        return lower.endsWith(".obj") || lower.endsWith(".ply") || lower.endsWith(".mtl") || lower.endsWith(".png")
                || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".webp") || lower.endsWith(".tif")
                || lower.endsWith(".tiff") || lower.endsWith(".glb") || lower.endsWith(".gltf") || lower.endsWith(".bin");
    }

    private void closeSave() {
        if (saveStream == null) return;
        try {
            saveStream.close();
        } catch (Exception ignored) {
        }
        saveStream = null;
    }

    private int ramGb() {
        try {
            android.app.ActivityManager manager = (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
            if (manager == null) return 8;
            android.app.ActivityManager.MemoryInfo info = new android.app.ActivityManager.MemoryInfo();
            manager.getMemoryInfo(info);
            int gb = (int) (info.totalMem / (1024L * 1024L * 1024L));
            return gb > 0 ? gb : 8;
        } catch (Throwable err) {
            return 8;
        }
    }

    private String bridgeScript() {
        return "(function(){if(window.kiln&&window.kiln.phone)return;"
                + "function pick(kind){return new Promise(function(resolve){window.__kilnResolve=function(value){window.__kilnResolve=null;resolve(value);};Kiln.pick(kind);});}"
                + "function b64(bytes){var chunk=0x8000;var parts=[];for(var i=0;i<bytes.length;i+=chunk){parts.push(String.fromCharCode.apply(null,bytes.subarray(i,i+chunk)));}return btoa(parts.join(''));}"
                + "window.kiln={desktop:true,phone:true,ramGb:" + ramGb() + ",openFolder:function(){return pick('folder');},openFiles:function(){return pick('files');},"
                + "saveBytes:function(filename,bytes){return new Promise(function(resolve,reject){try{Kiln.beginSave(filename);var size=192*1024;var at=0;"
                + "function step(){if(at>=bytes.length){resolve(Kiln.endSave()||filename);return;}var slice=bytes.subarray(at,Math.min(bytes.length,at+size));Kiln.appendSave(b64(slice));at+=size;setTimeout(step,0);}"
                + "step();}catch(err){reject(err);}});}};"
                + "})();";
    }

    private final class Bridge {
        @JavascriptInterface
        public void pick(String kind) {
            runOnUiThread(() -> {
                if ("folder".equals(kind)) {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    startActivityForResult(intent, PICK_TREE);
                } else {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"*/*"});
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(intent, PICK_FILES);
                }
            });
        }

        @JavascriptInterface
        public void beginSave(String filename) {
            closeSave();
            String safe = filename == null ? "kiln.bin" : filename.replaceAll("[\\\\/:*?\"<>|]", "_");
            if (safe.isEmpty()) safe = "kiln.bin";
            saveName = safe;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                    values.put(MediaStore.Downloads.MIME_TYPE, mimeFor(safe));
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Kiln");
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri != null) saveStream = getContentResolver().openOutputStream(uri);
                } else {
                    File dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Kiln");
                    if (!dir.isDirectory() && !dir.mkdirs()) return;
                    saveStream = new FileOutputStream(new File(dir, safe));
                }
            } catch (Exception err) {
                closeSave();
            }
        }

        @JavascriptInterface
        public void appendSave(String chunk) {
            if (saveStream == null || chunk == null || chunk.isEmpty()) return;
            try {
                saveStream.write(Base64.getDecoder().decode(chunk));
            } catch (Exception err) {
                closeSave();
            }
        }

        @JavascriptInterface
        public String endSave() {
            closeSave();
            return saveName.isEmpty() ? "" : "Downloads/Kiln/" + saveName;
        }
    }

    private static String mimeFor(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".glb")) return "model/gltf-binary";
        if (lower.endsWith(".zip")) return "application/zip";
        if (lower.endsWith(".obj")) return "model/obj";
        return "application/octet-stream";
    }

    private final class OpenHandler implements WebViewAssetLoader.PathHandler {
        @Override
        public WebResourceResponse handle(String path) {
            Uri uri = opened.get(path);
            if (uri == null) return null;
            try {
                InputStream stream = getContentResolver().openInputStream(uri);
                if (stream == null) return null;
                return new WebResourceResponse(mimeFor(path), null, stream);
            } catch (Exception err) {
                return null;
            }
        }
    }

    private static final class MimeAssets implements WebViewAssetLoader.PathHandler {
        private final WebViewAssetLoader.AssetsPathHandler inner;

        MimeAssets(Activity activity) {
            inner = new WebViewAssetLoader.AssetsPathHandler(activity);
        }

        @Override
        public WebResourceResponse handle(String path) {
            WebResourceResponse response = inner.handle(path);
            if (response == null || path == null) return response;
            String lower = path.toLowerCase(Locale.US);
            String mime = null;
            if (lower.endsWith(".js") || lower.endsWith(".mjs")) mime = "text/javascript";
            else if (lower.endsWith(".wasm")) mime = "application/wasm";
            else if (lower.endsWith(".json")) mime = "application/json";
            else if (lower.endsWith(".css")) mime = "text/css";
            else if (lower.endsWith(".svg")) mime = "image/svg+xml";
            else if (lower.endsWith(".woff2")) mime = "font/woff2";
            else if (lower.endsWith(".woff")) mime = "font/woff";
            if (mime == null) return response;
            response.setMimeType(mime);
            return response;
        }
    }
}
