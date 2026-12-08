package com.hoda.xixi;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.AtomicFile;
import android.util.JsonReader;
import android.util.JsonToken;
import android.util.Log;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.FrameLayout;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;

public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/assets/www/index.html";
    private static final int REQ_MIC = 11, REQ_SAVE = 12, REQ_PICK = 13;

    private WebView web;
    private AtomicFile ledger;
    private ValueCallback<Uri[]> fileCallback;
    private SpeechRecognizer recognizer;
    private boolean speechActive, speechDelivered;
    private String pendingName, pendingMime, pendingContent;
    private boolean micAsked;
    private volatile boolean quoteBusy;
    private GoogleCloud cloud;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        cloud = new GoogleCloud(this, BuildConfig.GOOGLE_SERVER_CLIENT_ID);
        ledger = new AtomicFile(new File(getNoBackupFilesDir(), "ledger.json"));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        web = new WebView(this);
        FrameLayout content = new FrameLayout(this);
        content.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(content);
        // Keep the web view below the status bar and clear of display cutouts.
        // Preserve the existing bottom inset behavior for the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.statusBars()
                    | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(safe.left, safe.top, safe.right, 0);
            return insets;
        });
        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain(HOST)
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return loader.shouldInterceptRequest(r.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                // App 內不跳轉到外部網頁；只有使用者點的 mailto（聯絡我們）與 https 連結（政策、資料出處）交給系統處理
                String scheme = u.getScheme();
                if ("mailto".equals(scheme) || "https".equals(scheme)) {
                    try { startActivity(new Intent("mailto".equals(scheme) ? Intent.ACTION_SENDTO : Intent.ACTION_VIEW, u)); }
                    catch (ActivityNotFoundException e) { toast("找不到可開啟的應用程式"); }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try {
                    // 不依網頁的 accept 過濾：各家檔案管理員對 .csv/.json 的 MIME 不一致，檔案內容由網頁端驗證
                    Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("*/*");
                    startActivityForResult(pick, REQ_PICK);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    toast("找不到可選檔案的應用程式");
                    return false;
                }
                return true;
            }
        });
        // 鍵盤升起時縮小網頁區，輸入欄位與按鈕才不會被鍵盤蓋住（Android 15 以上預設全螢幕，不會自動縮）
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            int ime = insets.getInsets(WindowInsets.Type.ime()).bottom;
            int bars = insets.getInsets(WindowInsets.Type.systemBars()).bottom;
            // 鍵盤高度轉成網頁的 CSS 像素交給網頁，由網頁讓內容避開鍵盤
            float dp = getResources().getDisplayMetrics().density;
            int css = ime > bars ? Math.round(ime / dp) : 0; // 全螢幕顯示：鍵盤高度已含導覽列，整段都要讓開
            android.util.Log.d("xixi", "ime=" + ime + " bars=" + bars + " css=" + css);
            web.evaluateJavascript("window.__xixiIme&&window.__xixiIme(" + css + ")", null);
            return insets;
        });
        web.addJavascriptInterface(new Bridge(), "XixiNative");
        web.loadUrl(START_URL);
    }

    @Override
    public void onBackPressed() {
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("window.__xixiBack?window.__xixiBack():false", value -> {
            if (!"true".equals(value)) finish();
        });
    }

    private void toast(String m) { Toast.makeText(this, m, Toast.LENGTH_LONG).show(); }

    private void cloudReply(int id, boolean ok, String json) {
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript("window.__xixiCloud&&window.__xixiCloud.done(" + id + "," + ok + "," + JSONObject.quote(json) + ")", null); });
    }

    private void js(String call) {
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript("window.__xixiSpeech&&window.__xixiSpeech." + call, null); });
    }

    // ---- 收盤價（證交所、櫃買中心公開 OpenAPI；政府資料開放授權條款第 1 版）----
    private static final String TWSE_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";
    private static final String TPEX_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes";

    private JSONObject readQuotes(String address, String codeKey, String closeKey) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(address).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(15000);
        c.setReadTimeout(40000);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("User-Agent", "Xixi/" + BuildConfig.VERSION_NAME + " (+support@hodagroup.tw)");
        try {
            // Log only the public market URL and fixed app metadata, never ledger data.
            Log.i("XixiQuotes", "GET " + address + " User-Agent: " + c.getRequestProperty("User-Agent"));
            int status = c.getResponseCode();
            Log.i("XixiQuotes", c.getURL().getHost() + " HTTP " + status);
            if (status != HttpURLConnection.HTTP_OK) throw new IOException("HTTP " + status);
            JSONObject prices = new JSONObject();
            String date = "";
            try (InputStream in = c.getInputStream(); JsonReader r = new JsonReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                r.beginArray();
                while (r.hasNext()) {
                    String code = null, close = null, d = null;
                    r.beginObject();
                    while (r.hasNext()) {
                        String name = r.nextName();
                        if (r.peek() != JsonToken.STRING) { r.skipValue(); continue; }
                        if (name.equals(codeKey)) code = r.nextString();
                        else if (name.equals(closeKey)) close = r.nextString();
                        else if (name.equals("Date")) d = r.nextString();
                        else r.skipValue();
                    }
                    r.endObject();
                    if (code == null || close == null || !close.matches("\\d+(\\.\\d+)?") || Double.parseDouble(close) <= 0) continue;
                    if (d != null && d.matches("\\d{7}") && d.compareTo(date) > 0) date = d;
                    prices.put(code, close);
                }
                r.endArray();
            }
            if (prices.length() == 0 || date.isEmpty()) throw new IOException("empty");
            Log.i("XixiQuotes", c.getURL().getHost() + " date=" + date + " count=" + prices.length());
            return new JSONObject().put("date", date).put("p", prices);
        } finally {
            c.disconnect();
        }
    }

    private void fetchQuotesNow() {
        JSONObject out = new JSONObject();
        String failure = "";
        try { out.put("twse", readQuotes(TWSE_URL, "Code", "ClosingPrice")); }
        catch (Exception e) { Log.w("XixiQuotes", "TWSE failed", e); failure = e.getClass().getSimpleName(); }
        try { out.put("tpex", readQuotes(TPEX_URL, "SecuritiesCompanyCode", "Close")); }
        catch (Exception e) { Log.w("XixiQuotes", "TPEx failed", e); failure = e.getClass().getSimpleName(); }
        final boolean any = out.has("twse") || out.has("tpex");
        final String payload = out.toString();
        final String reason = failure.isEmpty() ? "no data" : failure;
        runOnUiThread(() -> {
            quoteBusy = false;
            if (web == null) return;
            String call = any ? "result(" + JSONObject.quote(payload) + ")" : "error(" + JSONObject.quote(reason.contains("UnknownHost") || reason.contains("Connect") || reason.contains("Timeout") ? "網路無法連線" : "資料來源暫時無法使用") + ")";
            web.evaluateJavascript("window.__xixiQuotes&&window.__xixiQuotes." + call, null);
        });
    }

    // ---- 語音 ----
    private void speechError(String code) {
        if (speechDelivered) return;
        speechDelivered = true; speechActive = false;
        js("error(" + JSONObject.quote(code) + ")");
    }

    private void beginSpeech(String lang) {
        if (speechActive) return;
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { speechError("service-not-allowed"); return; }
        speechActive = true; speechDelivered = false;
        if (recognizer != null) recognizer.destroy();
        recognizer = SpeechRecognizer.createSpeechRecognizer(this);
        recognizer.setRecognitionListener(new RecognitionListener() {
            public void onReadyForSpeech(Bundle b) {}
            public void onBeginningOfSpeech() {}
            public void onRmsChanged(float v) {}
            public void onBufferReceived(byte[] b) {}
            public void onEndOfSpeech() {}
            public void onPartialResults(Bundle b) {}
            public void onEvent(int t, Bundle b) {}
            public void onError(int e) {
                String code;
                switch (e) {
                    case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: code = "not-allowed"; break;
                    case SpeechRecognizer.ERROR_NETWORK:
                    case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: code = "network"; break;
                    case SpeechRecognizer.ERROR_NO_MATCH:
                    case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: code = "no-speech"; break;
                    case SpeechRecognizer.ERROR_CLIENT:
                    case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: code = "aborted"; break;
                    default: code = "service-not-allowed";
                }
                speechError(code);
            }
            public void onResults(Bundle b) {
                ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if (r == null || r.isEmpty()) { speechError("no-speech"); return; }
                speechDelivered = true; speechActive = false;
                js("result(" + JSONObject.quote(r.get(0)) + ")");
            }
        });
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang == null || lang.isEmpty() ? "zh-TW" : lang);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        recognizer.startListening(i);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code != REQ_MIC) return;
        if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) beginSpeech("zh-TW");
        else { speechDelivered = false; speechError("not-allowed"); }
    }

    // ---- 存檔 / 選檔 ----
    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == GoogleCloud.REQ_AUTH) {
            cloud.onAuthResult(res, data);
        } else if (req == REQ_PICK) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
                fileCallback = null;
            }
        } else if (req == REQ_SAVE) {
            String name = pendingName, content = pendingContent;
            pendingName = pendingMime = pendingContent = null;
            if (res != RESULT_OK || data == null || data.getData() == null || content == null) { toast("已取消存檔"); return; }
            try (OutputStream out = getContentResolver().openOutputStream(data.getData(), "wt")) {
                out.write(content.getBytes(StandardCharsets.UTF_8));
                toast("已儲存：" + name);
            } catch (Exception e) {
                toast("存檔失敗，請換一個位置再試");
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (recognizer != null) recognizer.destroy();
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        super.onDestroy();
    }

    private final class Bridge {
        /** 真的 Google 備份是否啟用：debug 版預設用網頁端的假雲端（給 QA），release 版一律真的。 */
        @JavascriptInterface
        public boolean realCloud() { return !BuildConfig.FAKE_CLOUD; }

        /** 版本與機型，附在「聯絡我們」信件裡；不含任何個資。 */
        @JavascriptInterface
        public String deviceInfo() {
            return android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL + "・Android " + android.os.Build.VERSION.RELEASE;
        }

        @JavascriptInterface
        public void cloudCall(int id, String op, String args) {
            cloud.run(op, args, new GoogleCloud.Done() {
                @Override public void ok(String json) { cloudReply(id, true, json); }
                @Override public void fail(String code, String message) {
                    JSONObject o = new JSONObject();
                    try { o.put("code", code); o.put("message", message); } catch (org.json.JSONException ignored) { }
                    cloudReply(id, false, o.toString());
                }
            });
        }

        @JavascriptInterface
        public String readLedger() {
            try {
                return new String(ledger.readFully(), StandardCharsets.UTF_8);
            } catch (FileNotFoundException e) {
                if (!ledger.getBaseFile().exists()) return null;
                throw new IllegalStateException("Unable to open the ledger", e);
            } catch (IOException e) {
                throw new IllegalStateException("Unable to read the ledger", e);
            }
        }

        @JavascriptInterface
        public boolean writeLedger(String content) {
            FileOutputStream output = null;
            try {
                output = ledger.startWrite();
                output.write(content.getBytes(StandardCharsets.UTF_8));
                output.getFD().sync();
                ledger.finishWrite(output);
                return true;
            } catch (IOException e) {
                ledger.failWrite(output);
                Log.e("XixiLedger", "Unable to save the ledger", e);
                return false;
            }
        }

        @JavascriptInterface
        public void fetchQuotes() {
            if (quoteBusy) return;
            quoteBusy = true;
            new Thread(MainActivity.this::fetchQuotesNow, "xixi-quotes").start();
        }

        @JavascriptInterface
        public void startListening(String lang) {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) beginSpeech(lang);
                else if (!micAsked || shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
                    micAsked = true; speechDelivered = false; speechActive = false;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                } else { speechDelivered = false; speechError("not-allowed"); }
            });
        }

        @JavascriptInterface
        public void stopListening() { runOnUiThread(() -> { if (recognizer != null && speechActive) recognizer.stopListening(); }); }

        @JavascriptInterface
        public void cancelListening() {
            runOnUiThread(() -> { if (recognizer != null) recognizer.cancel(); speechActive = false; speechDelivered = true; js("end()"); });
        }

        @JavascriptInterface
        public void saveFile(String name, String mime, String content) {
            runOnUiThread(() -> {
                pendingName = name; pendingMime = mime; pendingContent = content;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(mime);
                i.putExtra(Intent.EXTRA_TITLE, name);
                startActivityForResult(i, REQ_SAVE);
            });
        }
    }
}
