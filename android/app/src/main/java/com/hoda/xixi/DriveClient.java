package com.hoda.xixi;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URLEncoder;
import java.time.Instant;
import java.util.UUID;

/**
 * Drive REST v3 對 appDataFolder 的讀寫。只有一個檔案 xixi-backup.json，內容是網頁端交來的備份 JSON，
 * 另外加上 revision（隨機值）與 at（寫入時間）。網路層和取 token 都由外部注入，方便單元測試。
 */
final class DriveClient {
    static final String FILE_NAME = "xixi-backup.json";
    // REST 端點（需帶 token 才能呼叫，不是給使用者開的網頁連結）
    private static final String HOST = "www.googleapis.com";
    private static final String API = "https://" + HOST + "/drive/v3/files";
    private static final String UPLOAD = "https://" + HOST + "/upload/drive/v3/files";

    interface Http {
        /** body 為 null 代表不送內容；回傳 HTTP 狀態與文字內容。網路不通要丟 IOException。 */
        Response send(String method, String url, String token, String contentType, String body) throws IOException;
    }

    interface Tokens {
        String get(boolean refresh) throws CloudException;
    }

    static final class Response {
        final int status;
        final String body;
        Response(int status, String body) { this.status = status; this.body = body; }
    }

    static final class CloudException extends Exception {
        final String code;
        CloudException(String code, String message) { super(message); this.code = code; }
    }

    private final Http http;
    private final Tokens tokens;

    DriveClient(Http http, Tokens tokens) { this.http = http; this.tokens = tokens; }

    /** 回傳雲端檔案內容（JSON 字串），沒有備份回傳 null。 */
    String read() throws CloudException {
        String id = findId();
        return id == null ? null : download(id);
    }

    /** revision 是網頁端目前認得的雲端版本（沒有則 null）；與雲端不同就丟 conflict。回傳寫入後的 JSON。 */
    String write(String backupJson, String revision) throws CloudException {
        String id = findId();
        String current = id == null ? null : download(id);
        String currentRevision = null;
        if (current != null) {
            try { currentRevision = new JSONObject(current).optString("revision", null); }
            catch (JSONException e) { throw new CloudException("failed", "雲端備份格式無法辨識"); }
        }
        if (currentRevision == null ? revision != null : !currentRevision.equals(revision)) {
            throw new CloudException("conflict", "雲端備份已變更");
        }
        String stamped;
        try {
            JSONObject json = new JSONObject(backupJson);
            json.put("revision", UUID.randomUUID().toString());
            json.put("at", Instant.now().toString());
            stamped = json.toString();
        } catch (JSONException e) {
            throw new CloudException("failed", "備份內容無法辨識");
        }
        if (id == null) {
            String boundary = "xixi" + UUID.randomUUID().toString().replace("-", "");
            String meta = "{\"name\":\"" + FILE_NAME + "\",\"parents\":[\"appDataFolder\"]}";
            String body = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + meta +
                    "\r\n--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + stamped +
                    "\r\n--" + boundary + "--";
            call("POST", UPLOAD + "?uploadType=multipart&fields=id", "multipart/related; boundary=" + boundary, body);
        } else {
            call("PATCH", UPLOAD + "/" + id + "?uploadType=media&fields=id", "application/json; charset=UTF-8", stamped);
        }
        return stamped;
    }

    private String findId() throws CloudException {
        try {
            String q = URLEncoder.encode("name='" + FILE_NAME + "' and trashed=false", "UTF-8");
            String body = call("GET", API + "?spaces=appDataFolder&pageSize=1&fields=files(id)&q=" + q, null, null);
            org.json.JSONArray files = new JSONObject(body).optJSONArray("files");
            return files == null || files.length() == 0 ? null : files.getJSONObject(0).getString("id");
        } catch (JSONException | java.io.UnsupportedEncodingException e) {
            throw new CloudException("failed", "雲端回應格式無法辨識");
        }
    }

    private String download(String id) throws CloudException {
        return call("GET", API + "/" + id + "?alt=media", null, null);
    }

    private String call(String method, String url, String type, String body) throws CloudException {
        boolean refreshed = false;
        while (true) {
            Response r;
            try {
                r = http.send(method, url, tokens.get(refreshed), type, body);
            } catch (IOException e) {
                throw new CloudException("offline", "網路無法連線");
            }
            if (r.status == 401 && !refreshed) { refreshed = true; continue; }
            if (r.status >= 200 && r.status < 300) return r.body;
            if (r.status == 401 || r.status == 403 && r.body.contains("insufficientPermissions")) {
                throw new CloudException("auth", "Google 授權失效，請重新登入");
            }
            if (r.status == 429 || r.status >= 500) throw new CloudException("failed", "Google 暫時無法使用（" + r.status + "）");
            throw new CloudException("failed", "Google 雲端硬碟回應 " + r.status);
        }
    }
}
