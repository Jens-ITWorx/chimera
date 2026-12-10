package com.itworx.chimera.companion;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

final class ServerOrigin {
    private ServerOrigin() {}

    static URI configured(String input) {
        URI uri = URI.create(input.trim());
        if (!isHttps(uri) || uri.getRawQuery() != null || uri.getRawFragment() != null
                || !(uri.getPath().isEmpty() || uri.getPath().equals("/"))) {
            throw new IllegalArgumentException("Expected a Chimera HTTPS origin");
        }
        try {
            return new URI("https", null, uri.getHost().toLowerCase(Locale.ROOT),
                    port(uri) == 443 ? -1 : port(uri), "/", null, null);
        } catch (URISyntaxException error) {
            throw new IllegalArgumentException("Invalid HTTPS origin", error);
        }
    }

    static boolean contains(URI server, String address) {
        try {
            URI candidate = URI.create(address);
            return server != null && isHttps(candidate)
                    && server.getHost().equalsIgnoreCase(candidate.getHost())
                    && port(server) == port(candidate);
        } catch (IllegalArgumentException error) {
            return false;
        }
    }

    static URI wakePage(URI server) {
        return server.resolve("#/console/remote-play");
    }

    static URI androidLatest(URI server) {
        return server.resolve("api/android/latest");
    }

    static URI androidDownload(URI server, String downloadPath) {
        if (server == null || downloadPath == null
                || !downloadPath.matches("^/pork-cache/android/Chimera-Android-\\d{1,8}\\.\\d{1,8}\\.\\d{1,8}\\.apk$")) {
            return null;
        }
        URI resolved = server.resolve(downloadPath);
        return contains(server, resolved.toString()) ? resolved : null;
    }

    static boolean isNewerVersion(String currentVersion, String latestVersion) {
        int[] current = parseVersion(currentVersion);
        int[] latest = parseVersion(latestVersion);
        if (current == null || latest == null) return false;
        for (int i = 0; i < 3; i++) {
            if (latest[i] != current[i]) return latest[i] > current[i];
        }
        return false;
    }

    static boolean validVersion(String version) {
        return parseVersion(version) != null;
    }

    static URI verifiedAndroidDownload(URI server, String version, String downloadPath) {
        if (!validVersion(version) || !("/pork-cache/android/Chimera-Android-" + version + ".apk").equals(downloadPath)) {
            return null;
        }
        return androidDownload(server, downloadPath);
    }

    private static int[] parseVersion(String version) {
        if (version == null || !version.trim().matches("^\\d{1,8}\\.\\d{1,8}\\.\\d{1,8}$")) return null;
        String[] parts = version.trim().split("\\.");
        return new int[]{Integer.parseInt(parts[0]), Integer.parseInt(parts[1]), Integer.parseInt(parts[2])};
    }

    private static boolean isHttps(URI uri) {
        return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
                && uri.getRawUserInfo() == null && uri.getPort() != 0 && uri.getPort() <= 65535;
    }

    private static int port(URI uri) {
        return uri.getPort() < 0 ? 443 : uri.getPort();
    }
}
