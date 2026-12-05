package com.maimemo.cet4reader;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int NOTIF_PERM_REQUEST = 1002;
    private static final String BACKUP_FILE_NAME = "maimemo_state_backup.json";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private Uri cameraImageUri;
    private TextToSpeech tts;
    private volatile boolean ttsInitialized = false;
    private volatile boolean ttsEnglishOk = false;
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private OnBackInvokedCallback backCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        tts = new TextToSpeech(this, status -> {
            if (status == TextToSpeech.SUCCESS) {
                ttsInitialized = true;
                int res = tts.setLanguage(Locale.US);
                if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                    res = tts.setLanguage(Locale.ENGLISH);
                }
                ttsEnglishOk = res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED;
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {}

                    @Override
                    public void onDone(String utteranceId) {
                        if ("final_chunk".equals(utteranceId)) {
                            mainHandler.post(() -> {
                                if (webView != null) {
                                    webView.evaluateJavascript("window.__onTtsDone && window.__onTtsDone();", null);
                                }
                            });
                        }
                    }

                    @Override
                    @SuppressWarnings("deprecation")
                    public void onError(String utteranceId) {
                        mainHandler.post(() -> {
                            if (webView != null) {
                                webView.evaluateJavascript("window.__onTtsDone && window.__onTtsDone();", null);
                            }
                        });
                    }
                });
            }
        });

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme()) && "appassets.local".equals(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.isEmpty() || "/".equals(path)) {
                        path = "/index.html";
                    }
                    String assetPath = "www" + path;
                    try {
                        InputStream is = getAssets().open(assetPath);
                        String mime = guessMime(path);
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Access-Control-Allow-Origin", "*");
                        return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, is);
                    } catch (IOException e) {
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;
                cameraImageUri = null;

                boolean wantsImage = false;
                String[] accepts = fileChooserParams != null ? fileChooserParams.getAcceptTypes() : null;
                if (accepts != null) {
                    for (String a : accepts) {
                        if (a != null && a.toLowerCase(Locale.US).contains("image")) {
                            wantsImage = true;
                            break;
                        }
                    }
                }

                Intent contentIntent = fileChooserParams != null ? fileChooserParams.createIntent() : new Intent(Intent.ACTION_GET_CONTENT);
                if (wantsImage) {
                    contentIntent = new Intent(Intent.ACTION_GET_CONTENT);
                    contentIntent.addCategory(Intent.CATEGORY_OPENABLE);
                    contentIntent.setType("image/*");
                }

                Intent[] extraIntents = new Intent[0];
                if (wantsImage) {
                    try {
                        ContentValues cv = new ContentValues();
                        cv.put(MediaStore.Images.Media.DISPLAY_NAME, "essay_" + System.currentTimeMillis() + ".jpg");
                        cv.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                        cameraImageUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                        if (cameraImageUri != null) {
                            Intent camIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                            camIntent.putExtra(MediaStore.EXTRA_OUTPUT, cameraImageUri);
                            extraIntents = new Intent[] { camIntent };
                        }
                    } catch (Exception ignored) {
                        cameraImageUri = null;
                    }
                }

                Intent chooser = Intent.createChooser(contentIntent, wantsImage ? "拍照或选择手写作文照片" : "选择文件");
                if (extraIntents.length > 0) {
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, extraIntents);
                }
                try {
                    startActivityForResult(chooser, FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    cameraImageUri = null;
                    return false;
                }
                return true;
            }
        });

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backCallback = () -> handleBackAction();
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                backCallback
            );
        }

        webView.loadUrl("https://appassets.local/index.html");
    }

    private void handleBackAction() {
        if (webView != null) {
            webView.evaluateJavascript(
                "(function(){ return window.__handleAndroidBack ? window.__handleAndroidBack() : false; })()",
                value -> {
                    if (!"true".equals(value)) {
                        finish();
                    }
                }
            );
        } else {
            finish();
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBackAction();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                if ((results == null || results.length == 0) && resultCode == RESULT_OK && cameraImageUri != null) {
                    results = new Uri[] { cameraImageUri };
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
                cameraImageUri = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) {
            webView.evaluateJavascript("window.__onAppBackground && window.__onAppBackground();", null);
        }
    }

    @Override
    protected void onDestroy() {
        executor.shutdownNow();
        if (tts != null) {
            tts.stop();
            tts.shutdown();
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    private static List<String> splitForTts(String text, int maxLen) {
        List<String> chunks = new ArrayList<>();
        String[] sentences = text.split("(?<=[.!?\\n])\\s+");
        StringBuilder cur = new StringBuilder();
        for (String s : sentences) {
            if (s.trim().isEmpty()) continue;
            if (cur.length() + s.length() + 1 > maxLen && cur.length() > 0) {
                chunks.add(cur.toString());
                cur.setLength(0);
            }
            if (s.length() > maxLen) {
                for (int i = 0; i < s.length(); i += maxLen) {
                    chunks.add(s.substring(i, Math.min(s.length(), i + maxLen)));
                }
            } else {
                if (cur.length() > 0) cur.append(" ");
                cur.append(s);
            }
        }
        if (cur.length() > 0) chunks.add(cur.toString());
        return chunks;
    }

    private static String guessMime(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    private static String readAll(InputStream is) throws IOException {
        if (is == null) return "";
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[4096];
        int n;
        while ((n = is.read(chunk)) != -1) {
            buffer.write(chunk, 0, n);
        }
        return buffer.toString(StandardCharsets.UTF_8.name());
    }

    public class AndroidBridge {

        @JavascriptInterface
        public void httpRequest(String reqId, String method, String urlStr, String headersJson, String bodyStr) {
            executor.execute(() -> {
                HttpURLConnection conn = null;
                int status = 0;
                String respText = "";
                String errMsg = "";
                boolean ok = false;
                try {
                    conn = openConfiguredConnection(method, urlStr, headersJson, bodyStr);
                    status = conn.getResponseCode();
                    InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    respText = readAll(is);
                    ok = status >= 200 && status < 300;
                } catch (Exception e) {
                    errMsg = e.getMessage() != null ? e.getMessage() : e.toString();
                } finally {
                    if (conn != null) conn.disconnect();
                }

                final String js = "window.__onNativeHttpResponse("
                    + JSONObject.quote(reqId) + ","
                    + ok + ","
                    + status + ","
                    + JSONObject.quote(respText) + ","
                    + JSONObject.quote(errMsg) + ");";
                mainHandler.post(() -> {
                    if (webView != null) webView.evaluateJavascript(js, null);
                });
            });
        }

        @JavascriptInterface
        public void httpStreamRequest(String reqId, String method, String urlStr, String headersJson, String bodyStr) {
            executor.execute(() -> {
                HttpURLConnection conn = null;
                int status = 0;
                String errMsg = "";
                boolean ok = false;
                try {
                    conn = openConfiguredConnection(method, urlStr, headersJson, bodyStr);
                    status = conn.getResponseCode();
                    ok = status >= 200 && status < 300;
                    InputStream is = ok ? conn.getInputStream() : conn.getErrorStream();
                    if (is != null) {
                        if (!ok) {
                            errMsg = readAll(is);
                        } else {
                            BufferedReader reader = new BufferedReader(
                                new InputStreamReader(is, StandardCharsets.UTF_8)
                            );
                            String line;
                            while ((line = reader.readLine()) != null) {
                                final String chunkJs = "window.__onNativeStreamChunk("
                                    + JSONObject.quote(reqId) + ","
                                    + JSONObject.quote(line) + ");";
                                mainHandler.post(() -> {
                                    if (webView != null) webView.evaluateJavascript(chunkJs, null);
                                });
                            }
                        }
                    }
                } catch (Exception e) {
                    ok = false;
                    errMsg = e.getMessage() != null ? e.getMessage() : e.toString();
                } finally {
                    if (conn != null) conn.disconnect();
                }

                final String endJs = "window.__onNativeStreamEnd("
                    + JSONObject.quote(reqId) + ","
                    + ok + ","
                    + status + ","
                    + JSONObject.quote(errMsg) + ");";
                mainHandler.post(() -> {
                    if (webView != null) webView.evaluateJavascript(endJs, null);
                });
            });
        }

        private HttpURLConnection openConfiguredConnection(
            String method, String urlStr, String headersJson, String bodyStr
        ) throws Exception {
            URL url = new URL(urlStr);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method == null || method.isEmpty() ? "GET" : method.toUpperCase(Locale.US));
            conn.setConnectTimeout(25000);
            conn.setReadTimeout(120000);
            conn.setDoInput(true);

            if (headersJson != null && !headersJson.isEmpty()) {
                JSONObject hObj = new JSONObject(headersJson);
                Iterator<String> keys = hObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    conn.setRequestProperty(k, hObj.optString(k, ""));
                }
            }

            if (bodyStr != null && !bodyStr.isEmpty() && !"GET".equalsIgnoreCase(conn.getRequestMethod())) {
                conn.setDoOutput(true);
                byte[] bytes = bodyStr.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
            }
            return conn;
        }

        @JavascriptInterface
        public boolean speak(String text, String accent) {
            return speakWithRate(text, accent, 0.95f);
        }

        @JavascriptInterface
        public boolean speakWithRate(String text, String accent, float rate) {
            if (tts == null || !ttsInitialized || !ttsEnglishOk || text == null || text.trim().isEmpty()) {
                return false;
            }
            final float safeRate = Math.max(0.5f, Math.min(1.8f, rate));
            mainHandler.post(() -> {
                Locale loc = "uk".equalsIgnoreCase(accent) ? Locale.UK : Locale.US;
                int res = tts.setLanguage(loc);
                if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                    tts.setLanguage(Locale.ENGLISH);
                }
                tts.setSpeechRate(safeRate);
                List<String> chunks = splitForTts(text.trim(), 350);
                for (int i = 0; i < chunks.size(); i++) {
                    int mode = i == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                    String uid = (i == chunks.size() - 1) ? "final_chunk" : ("chunk_" + i);
                    tts.speak(chunks.get(i), mode, null, uid);
                }
            });
            return true;
        }

        @JavascriptInterface
        public void setKeepScreenOn(boolean keepOn) {
            mainHandler.post(() -> {
                if (keepOn) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        @JavascriptInterface
        public void testDailySyncNow() {
            executor.execute(() -> {
                String result = DailySyncHelper.runBackgroundSync(getApplicationContext());
                boolean ok = result != null && result.startsWith("OK:");
                String js = "window.__onDailySyncTestResult && window.__onDailySyncTestResult("
                    + ok + "," + JSONObject.quote(result != null ? result : "") + ");";
                mainHandler.post(() -> {
                    if (webView != null) webView.evaluateJavascript(js, null);
                });
            });
        }

        @JavascriptInterface
        public void stopSpeak() {
            mainHandler.post(() -> {
                if (tts != null) tts.stop();
            });
        }

        @JavascriptInterface
        public void saveBackupFile(String jsonStr) {
            executor.execute(() -> {
                try {
                    DailySyncHelper.writeFileUtf8(new File(getFilesDir(), BACKUP_FILE_NAME), jsonStr);
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public String loadBackupFile() {
            try {
                File f = new File(getFilesDir(), BACKUP_FILE_NAME);
                if (!f.exists()) return "";
                return DailySyncHelper.readFileUtf8(f);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void saveSyncConfig(String token, boolean enabled, int hour, int minute) {
            DailySyncHelper.saveConfig(getApplicationContext(), token, enabled, hour, minute);
            if (enabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    mainHandler.post(() -> requestPermissions(
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        NOTIF_PERM_REQUEST
                    ));
                }
            }
        }

        @JavascriptInterface
        public String consumeBackgroundSnapshots() {
            return DailySyncHelper.consumeSnapshots(getApplicationContext());
        }

        @JavascriptInterface
        public void shareText(String title, String content) {
            mainHandler.post(() -> {
                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType("text/plain");
                sendIntent.putExtra(Intent.EXTRA_SUBJECT, title);
                sendIntent.putExtra(Intent.EXTRA_TEXT, content);
                startActivity(Intent.createChooser(sendIntent, title));
            });
        }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public void setSystemBarDarkMode(boolean isDark) {
            mainHandler.post(() -> {
                Window window = getWindow();
                if (window == null) return;
                int bg = isDark ? Color.parseColor("#111315") : Color.WHITE;
                window.setStatusBarColor(bg);
                window.setNavigationBarColor(bg);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    WindowInsetsController ctrl = window.getInsetsController();
                    if (ctrl != null) {
                        int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                        ctrl.setSystemBarsAppearance(isDark ? 0 : mask, mask);
                    }
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    View decor = window.getDecorView();
                    int flags = decor.getSystemUiVisibility();
                    int lightFlags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    decor.setSystemUiVisibility(isDark ? (flags & ~lightFlags) : (flags | lightFlags));
                } else {
                    View decor = window.getDecorView();
                    int flags = decor.getSystemUiVisibility();
                    decor.setSystemUiVisibility(
                        isDark ? (flags & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR) : (flags | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
                    );
                }
            });
        }

        @JavascriptInterface
        public boolean isNotificationGranted() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            }
            return true;
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            mainHandler.post(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                    intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                    startActivity(intent);
                } catch (Exception e) {
                    Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    fallback.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(fallback);
                }
            });
        }
    }
}
