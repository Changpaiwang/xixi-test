package com.hoda.xixi;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

public class DriveClientTest {
    /** 模擬 Drive appDataFolder：只有一個檔案。 */
    static final class FakeDrive implements DriveClient.Http {
        String content;            // null = 沒檔案
        boolean offline;
        int failTokenOnce;         // 前幾次回 401
        int status = 0;            // 非 0 = 一律回這個狀態
        String errBody = "";
        final List<String> calls = new ArrayList<>();
        final List<String> tokensSeen = new ArrayList<>();

        public DriveClient.Response send(String m, String url, String token, String type, String body) throws IOException {
            calls.add(m + " " + url);
            tokensSeen.add(token);
            if (offline) throw new IOException("down");
            if (failTokenOnce > 0) { failTokenOnce--; return new DriveClient.Response(401, "{}"); }
            if (status != 0) return new DriveClient.Response(status, errBody);
            if (m.equals("GET") && url.contains("spaces=appDataFolder"))
                return new DriveClient.Response(200, content == null ? "{\"files\":[]}" : "{\"files\":[{\"id\":\"F1\"}]}");
            if (m.equals("GET") && url.contains("alt=media")) return new DriveClient.Response(200, content);
            if (m.equals("POST")) { content = body.substring(body.indexOf("\r\n\r\n", body.indexOf("\r\n\r\n") + 4) + 4, body.lastIndexOf("\r\n--")); return new DriveClient.Response(200, "{\"id\":\"F1\"}"); }
            if (m.equals("PATCH")) { content = body; return new DriveClient.Response(200, "{\"id\":\"F1\"}"); }
            return new DriveClient.Response(404, "");
        }
    }

    private static DriveClient.Tokens tok() { return refresh -> refresh ? "T2" : "T1"; }

    @Test public void readEmptyReturnsNull() throws Exception {
        FakeDrive d = new FakeDrive();
        assertNull(new DriveClient(d, tok()).read());
    }

    @Test public void firstWriteCreatesThenUpdatesWithRevision() throws Exception {
        FakeDrive d = new FakeDrive();
        DriveClient c = new DriveClient(d, tok());
        String w1 = c.write("{\"trades\":[1]}", null);
        String rev1 = new JSONObject(w1).getString("revision");
        assertEquals(w1, c.read());
        assertTrue(d.calls.stream().anyMatch(x -> x.startsWith("POST")));
        String w2 = c.write("{\"trades\":[1,2]}", rev1);
        assertNotEquals(rev1, new JSONObject(w2).getString("revision"));
        assertTrue(d.calls.get(d.calls.size() - 1).startsWith("PATCH"));
    }

    @Test public void staleRevisionIsConflict() throws Exception {
        FakeDrive d = new FakeDrive();
        DriveClient c = new DriveClient(d, tok());
        c.write("{\"a\":1}", null);
        try { c.write("{\"a\":2}", "old"); fail(); } catch (DriveClient.CloudException e) { assertEquals("conflict", e.code); }
        try { c.write("{\"a\":2}", null); fail(); } catch (DriveClient.CloudException e) { assertEquals("conflict", e.code); }
    }

    @Test public void revisionGivenButCloudEmptyIsConflict() {
        try { new DriveClient(new FakeDrive(), tok()).write("{}", "x"); fail(); }
        catch (DriveClient.CloudException e) { assertEquals("conflict", e.code); }
    }

    @Test public void retriesOnceOn401WithFreshToken() throws Exception {
        FakeDrive d = new FakeDrive();
        d.failTokenOnce = 1;
        assertNull(new DriveClient(d, tok()).read());
        assertEquals("T1", d.tokensSeen.get(0));
        assertEquals("T2", d.tokensSeen.get(1));
    }

    @Test public void persistent401IsAuth() {
        FakeDrive d = new FakeDrive();
        d.failTokenOnce = 5;
        try { new DriveClient(d, tok()).read(); fail(); } catch (DriveClient.CloudException e) { assertEquals("auth", e.code); }
    }

    @Test public void offlineAndServerErrors() {
        FakeDrive d = new FakeDrive();
        d.offline = true;
        try { new DriveClient(d, tok()).read(); fail(); } catch (DriveClient.CloudException e) { assertEquals("offline", e.code); }
        d.offline = false; d.status = 503;
        try { new DriveClient(d, tok()).read(); fail(); } catch (DriveClient.CloudException e) { assertEquals("failed", e.code); }
        d.status = 403; d.errBody = "insufficientPermissions";
        try { new DriveClient(d, tok()).read(); fail(); } catch (DriveClient.CloudException e) { assertEquals("auth", e.code); }
    }

    @Test public void corruptRemoteIsFailedNotOverwritten() throws Exception {
        FakeDrive d = new FakeDrive();
        d.content = "not json";
        try { new DriveClient(d, tok()).write("{}", null); fail(); } catch (DriveClient.CloudException e) { assertEquals("failed", e.code); }
        assertEquals("not json", d.content);
    }
}
