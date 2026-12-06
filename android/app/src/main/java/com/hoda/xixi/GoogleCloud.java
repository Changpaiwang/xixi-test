package com.hoda.xixi;

import android.accounts.Account;
import android.app.Activity;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import android.os.CancellationSignal;
import android.util.Base64;

import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * 真的 Google 登入與備份：Credential Manager 取得登入身分 → AuthorizationClient 申請 drive.appdata →
 * Drive REST v3 讀寫 appDataFolder。只申請 openid、email（登入身分）與 drive.appdata。
 * 用戶端 ID 來自建置設定（BuildConfig.GOOGLE_SERVER_CLIENT_ID），沒有設定時登入會回報 not-configured。
 */
final class GoogleCloud {
    static final int REQ_AUTH = 21;
    private static final String SCOPE = "https://www.googleapis.com/auth/drive.appdata";

    interface Done {
        void ok(String json);
        void fail(String code, String message);
    }

    private final Activity act;
    private final String clientId;
    private final SharedPreferences prefs;
    private final ExecutorService pool = Executors.newSingleThreadExecutor(r -> new Thread(r, "xixi-cloud"));
    private final DriveClient drive;
    private volatile CompletableFuture<AuthorizationResult> pendingAuth;

    GoogleCloud(Activity act, String clientId) {
        this.act = act;
        this.clientId = clientId == null ? "" : clientId.trim();
        this.prefs = act.getSharedPreferences("xixi_google", Activity.MODE_PRIVATE);
        this.drive = new DriveClient(GoogleCloud::send, refresh -> {
            if (!configured()) throw new DriveClient.CloudException("not-configured", "尚未設定 Google 用戶端");
            String email = prefs.getString("email", null);
            if (email == null) throw new DriveClient.CloudException("no-account", "請先登入 Google");
            return accessToken(email, false);
        });
    }

    boolean configured() { return !clientId.isEmpty(); }

    void run(String op, String args, Done done) {
        switch (op) {
            case "signIn": signIn(done); break;
            case "signOut": signOut(done); break;
            case "read": async(done, () -> { String r = drive.read(); return r == null ? "null" : r; }); break;
            case "write": async(done, () -> {
                JSONObject a = new JSONObject(args);
                return drive.write(a.getJSONObject("backup").toString(), a.isNull("revision") ? null : a.getString("revision"));
            }); break;
            default: done.fail("failed", "unknown op " + op);
        }
    }

    private interface Job { String call() throws Exception; }

    private void async(Done done, Job job) {
        pool.execute(() -> {
            try { done.ok(job.call()); }
            catch (DriveClient.CloudException e) { done.fail(e.code, e.getMessage()); }
            catch (Exception e) { done.fail("failed", String.valueOf(e.getMessage())); }
        });
    }

    // ---- 登入 ----
    private void signIn(Done done) {
        if (!configured()) { done.fail("not-configured", "尚未設定 Google 用戶端"); return; }
        act.runOnUiThread(() -> {
            GetSignInWithGoogleOption option = new GetSignInWithGoogleOption.Builder(clientId).build();
            GetCredentialRequest request = new GetCredentialRequest.Builder().addCredentialOption(option).build();
            CredentialManager.create(act).getCredentialAsync(act, request, new CancellationSignal(), pool,
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse r) {
                        try {
                            if (!(r.getCredential() instanceof CustomCredential) ||
                                !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(r.getCredential().getType())) {
                                done.fail("failed", "不是 Google 帳號"); return;
                            }
                            GoogleIdTokenCredential g = GoogleIdTokenCredential.createFrom(r.getCredential().getData());
                            accessToken(g.getId(), true);
                            JSONObject out = new JSONObject();
                            out.put("id", subject(g.getIdToken(), g.getId()));
                            out.put("email", g.getId());
                            prefs.edit().putString("email", g.getId()).apply();
                            done.ok(out.toString());
                        } catch (DriveClient.CloudException e) {
                            done.fail(e.code, e.getMessage());
                        } catch (Exception e) {
                            done.fail("failed", String.valueOf(e.getMessage()));
                        }
                    }
                    @Override public void onError(GetCredentialException e) {
                        if (e instanceof GetCredentialCancellationException) done.fail("cancelled", "已取消登入");
                        else if (e instanceof NoCredentialException) done.fail("no-account", "這支手機沒有可用的 Google 帳號");
                        else done.fail("failed", String.valueOf(e.getMessage()));
                    }
                });
        });
    }

    private static String subject(String idToken, String fallback) {
        try {
            String payload = idToken.split("\\.")[1];
            byte[] raw = Base64.decode(payload, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
            return new JSONObject(new String(raw, StandardCharsets.UTF_8)).optString("sub", fallback);
        } catch (Exception e) { return fallback; }
    }

    private void signOut(Done done) {
        prefs.edit().remove("email").apply();
        act.runOnUiThread(() -> CredentialManager.create(act).clearCredentialStateAsync(new ClearCredentialStateRequest(),
            new CancellationSignal(), pool, new CredentialManagerCallback<Void, ClearCredentialException>() {
                @Override public void onResult(Void v) { done.ok("true"); }
                @Override public void onError(ClearCredentialException e) { done.ok("true"); } // 本機登出不因此失敗
            }));
    }

    // ---- 授權（Drive appdata）----
    private String accessToken(String email, boolean interactive) throws DriveClient.CloudException {
        AuthorizationRequest.Builder b = AuthorizationRequest.builder()
                .setRequestedScopes(Collections.singletonList(new Scope(SCOPE)))
                .setAccount(new Account(email, "com.google"));
        try {
            AuthorizationResult r = Tasks.await(Identity.getAuthorizationClient(act).authorize(b.build()), 30, TimeUnit.SECONDS);
            if (r.hasResolution()) {
                if (!interactive) throw new DriveClient.CloudException("auth", "請重新登入 Google 以授權備份");
                CompletableFuture<AuthorizationResult> f = new CompletableFuture<>();
                IntentSender sender = r.getPendingIntent().getIntentSender();
                pendingAuth = f;
                act.runOnUiThread(() -> {
                    try { act.startIntentSenderForResult(sender, REQ_AUTH, null, 0, 0, 0); }
                    catch (IntentSender.SendIntentException e) { f.completeExceptionally(e); }
                });
                try { r = f.get(5, TimeUnit.MINUTES); }
                finally { pendingAuth = null; }
            }
            if (r.getAccessToken() == null) throw new DriveClient.CloudException("auth", "沒有取得 Drive 授權");
            return r.getAccessToken();
        } catch (ExecutionException e) {
            Throwable c = e.getCause();
            if (c instanceof ApiException && ((ApiException) c).getStatusCode() == 16) {
                throw new DriveClient.CloudException(interactive ? "cancelled" : "auth",
                        interactive ? "已取消授權" : "請重新登入 Google 以授權備份");
            }
            if (c instanceof ApiException && ((ApiException) c).getStatusCode() == 7) throw new DriveClient.CloudException("offline", "網路無法連線");
            if (c instanceof java.io.IOException) throw new DriveClient.CloudException("offline", "網路無法連線");
            throw new DriveClient.CloudException("auth", "Google 授權失敗：" + (c == null ? e.getMessage() : c.getMessage()));
        } catch (java.util.concurrent.TimeoutException e) {
            throw new DriveClient.CloudException("offline", "連線逾時");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new DriveClient.CloudException("failed", "已中斷");
        }
    }

    /** MainActivity.onActivityResult 轉進來：同意畫面的結果。 */
    void onAuthResult(int resultCode, Intent data) {
        CompletableFuture<AuthorizationResult> f = pendingAuth;
        if (f == null) return;
        if (resultCode != Activity.RESULT_OK || data == null) {
            f.completeExceptionally(new ApiException(new com.google.android.gms.common.api.Status(16)));
            return;
        }
        try { f.complete(Identity.getAuthorizationClient(act).getAuthorizationResultFromIntent(data)); }
        catch (ApiException e) { f.completeExceptionally(e); }
    }

    // ---- HTTP ----
    private static DriveClient.Response send(String method, String url, String token, String type, String body) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("Accept", "application/json");
            if ("PATCH".equals(method)) { c.setRequestMethod("POST"); c.setRequestProperty("X-HTTP-Method-Override", "PATCH"); }
            else c.setRequestMethod(method);
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", type);
                try (OutputStream out = c.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
            }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            if (in != null) { byte[] b = new byte[8192]; int n; while ((n = in.read(b)) > 0) buf.write(b, 0, n); in.close(); }
            return new DriveClient.Response(status, buf.toString("UTF-8"));
        } finally { c.disconnect(); }
    }
}
