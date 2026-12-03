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
import android.util.Log;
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

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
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

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ledger = new AtomicFile(new File(getNoBackupFilesDir(), "ledger.json"));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        web = new WebView(this);
        setContentView(web);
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
                return !HOST.equals(r.getUrl().getHost()); // 只允許 App 內頁面，其他一律不跳轉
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
        web.addJavascriptInterface(new Bridge(), "XixiNative");
        web.loadUrl(START_URL);
    }

    private void toast(String m) { Toast.makeText(this, m, Toast.LENGTH_LONG).show(); }

    private void js(String call) {
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript("window.__xixiSpeech&&window.__xixiSpeech." + call, null); });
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
        if (req == REQ_PICK) {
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
