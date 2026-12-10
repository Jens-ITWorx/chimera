package com.itworx.chimera.companion;

import java.net.URI;

public final class ServerOriginTest {
    public static void main(String[] args) {
        URI publicServer = ServerOrigin.configured(" HTTPS://Console.Example.Org:443 ");
        check(publicServer.toString().equals("https://console.example.org/"));
        check(ServerOrigin.contains(publicServer, "https://console.example.org:443/#/console/status"));
        URI wake = ServerOrigin.wakePage(publicServer);
        check(ServerOrigin.contains(publicServer, wake.toString()));
        check(wake.toString().equals("https://console.example.org/#/console/remote-play"));
        check(ServerOrigin.contains(publicServer, "https://console.example.org/server-login.html"));
        check(!ServerOrigin.contains(publicServer, "https://console.example.org:8443/"));
        check(!ServerOrigin.contains(publicServer, "https://console.example.org.attacker.test/"));
        check(!ServerOrigin.contains(publicServer, "https://evil.example@console.example.org/"));
        check(!ServerOrigin.contains(publicServer, "http://console.example.org/"));
        check(!ServerOrigin.contains(publicServer, "javascript:alert(1)"));
        check(!ServerOrigin.contains(publicServer, "file:///sdcard/backup.pkg"));
        check(!ServerOrigin.contains(publicServer, "https://console.example.org:65536/"));
        check(ServerOrigin.configured("https://[2001:db8::1]:8443").toString()
                .equals("https://[2001:db8::1]:8443/"));
        for (String invalid : new String[]{"https://console.example.org/library", "https://console.example.org/?token=x",
                "https://console.example.org/#test", "https://owner@console.example.org", "http://example.org", ""}) {
            try {
                ServerOrigin.configured(invalid);
                throw new AssertionError("Accepted " + invalid);
            } catch (IllegalArgumentException expected) {
                // Settings only take an HTTPS origin.
            }
        }
        check(ServerOrigin.androidLatest(publicServer).toString().equals("https://console.example.org/api/android/latest"));
        check(ServerOrigin.androidDownload(publicServer, "/pork-cache/android/Chimera-Android-0.1.2.apk").toString()
                .equals("https://console.example.org/pork-cache/android/Chimera-Android-0.1.2.apk"));
        check(ServerOrigin.androidDownload(publicServer, "https://attacker.test/Chimera-Android-0.1.2.apk") == null);
        check(ServerOrigin.androidDownload(publicServer, "/pork-cache/android/../secret.apk") == null);
        check(ServerOrigin.androidDownload(publicServer, "/other/Chimera-Android-0.1.2.apk") == null);
        check(ServerOrigin.isNewerVersion("0.1.1", "0.1.2"));
        check(ServerOrigin.isNewerVersion("0.1.9", "0.2.0"));
        check(ServerOrigin.isNewerVersion("0.9.9", "1.0.0"));
        check(!ServerOrigin.isNewerVersion("0.1.2", "0.1.2"));
        check(!ServerOrigin.isNewerVersion("0.1.2", "0.1.1"));
        check(!ServerOrigin.isNewerVersion("0.1.2", "invalid"));
        String update = "/pork-cache/android/Chimera-Android-0.1.2.apk";
        check(ServerOrigin.verifiedAndroidDownload(publicServer, "0.1.2", update) != null);
        check(ServerOrigin.verifiedAndroidDownload(publicServer, "0.1.3", update) == null);
        check(ServerOrigin.verifiedAndroidDownload(publicServer, null, update) == null);
        check(ServerOrigin.verifiedAndroidDownload(publicServer, "0.1.2", "https://example.test" + update) == null);
        System.out.println("Chimera Android origin checks passed.");
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }
}
