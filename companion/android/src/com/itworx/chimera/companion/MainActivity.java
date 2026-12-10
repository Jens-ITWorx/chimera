package com.itworx.chimera.companion;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceResponse;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.Toolbar;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String SERVER = "server";
    private static final String INSTANCE_SERVER = "instanceServer";
    private static final String INSTANCE_PAGE = "instancePage";
    private static final int PICK_FILES = 1;
    private ValueCallback<Uri[]> pendingFiles;
    private FrameLayout content;
    private ScrollView errorPanel;
    private TextView errorTitle;
    private TextView errorMessage;
    private Button retry;
    private Button change;
    private ProgressBar loading;
    private TextView loadingText;
    private boolean showedPage;
    private WebView web;
    private URI server;
    private URI retryPage;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        int background = Color.rgb(11, 18, 32);
        getWindow().setStatusBarColor(background);
        getWindow().setNavigationBarColor(background);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(background);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        Toolbar toolbar = new Toolbar(this);
        toolbar.setTitle(R.string.app_name);
        toolbar.getMenu().add(R.string.home).setOnMenuItemClickListener(item -> { loadHome(); return true; });
        toolbar.getMenu().add(R.string.wake_ps5).setOnMenuItemClickListener(item -> {
            if (server == null) editServer();
            else loadPage(ServerOrigin.wakePage(server));
            return true;
        });
        toolbar.getMenu().add(R.string.reload).setOnMenuItemClickListener(item -> {
            if (web != null && errorPanel.getVisibility() != View.VISIBLE) web.reload();
            else retryConnection();
            return true;
        });
        toolbar.getMenu().add(R.string.check_update).setOnMenuItemClickListener(item -> {
            if (server == null) editServer();
            else checkForAppUpdate(true);
            return true;
        });
        toolbar.getMenu().add(R.string.change_server).setOnMenuItemClickListener(item -> { editServer(); return true; });
        root.addView(toolbar, new LinearLayout.LayoutParams(-1, -2));
        loading = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        loading.setProgressTintList(ColorStateList.valueOf(Color.rgb(106, 168, 255)));
        loading.setIndeterminateTintList(ColorStateList.valueOf(Color.rgb(106, 168, 255)));
        loading.setContentDescription(getString(R.string.loading_chimera));
        loading.setVisibility(View.INVISIBLE);
        root.addView(loading, new LinearLayout.LayoutParams(-1, dp(4)));

        content = new FrameLayout(this);
        root.addView(content, new LinearLayout.LayoutParams(-1, 0, 1));
        loadingText = new TextView(this);
        loadingText.setText(R.string.loading_chimera);
        loadingText.setTextSize(18);
        loadingText.setTextColor(Color.rgb(169, 182, 204));
        loadingText.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        loadingText.setVisibility(View.GONE);
        content.addView(loadingText, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        createErrorPanel();
        setContentView(root);
        String saved = getPreferences(MODE_PRIVATE).getString(SERVER, getString(R.string.default_server));
        try {
            server = ServerOrigin.configured(saved);
        } catch (IllegalArgumentException error) {
            showError(R.string.setup_detail);
            return;
        }
        createWebView();
        if (state != null && server.toASCIIString().equals(state.getString(INSTANCE_SERVER))) {
            String page = state.getString(INSTANCE_PAGE);
            if (page != null && ServerOrigin.contains(server, page)) retryPage = URI.create(page);
            if (web.restoreState(state) == null) retryConnection();
        } else {
            loadHome();
        }
        if (state == null) checkForAppUpdate(false);
    }

    private void createErrorPanel() {
        errorPanel = new ScrollView(this);
        errorPanel.setFillViewport(true);
        LinearLayout message = new LinearLayout(this);
        message.setOrientation(LinearLayout.VERTICAL);
        message.setGravity(Gravity.CENTER);
        message.setPadding(dp(24), dp(24), dp(24), dp(24));
        errorTitle = new TextView(this);
        errorTitle.setGravity(Gravity.CENTER);
        errorTitle.setTextSize(26);
        errorTitle.setTextColor(Color.rgb(238, 243, 251));
        errorTitle.setTypeface(null, android.graphics.Typeface.BOLD);
        errorTitle.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        if (Build.VERSION.SDK_INT >= 28) errorTitle.setAccessibilityHeading(true);
        message.addView(errorTitle);
        errorMessage = new TextView(this);
        errorMessage.setGravity(Gravity.CENTER);
        errorMessage.setTextSize(16);
        errorMessage.setTextColor(Color.rgb(169, 182, 204));
        errorMessage.setPadding(0, dp(8), 0, dp(16));
        message.addView(errorMessage);
        retry = new Button(this);
        retry.setMinHeight(dp(48));
        retry.setBackgroundTintList(ColorStateList.valueOf(Color.rgb(25, 99, 203)));
        retry.setTextColor(Color.WHITE);
        retry.setText(R.string.retry_connection);
        retry.setOnClickListener(view -> {
            if (server == null) editServer(); else retryConnection();
        });
        message.addView(retry);
        change = new Button(this, null, android.R.attr.borderlessButtonStyle);
        change.setMinHeight(dp(48));
        change.setText(R.string.change_server);
        change.setOnClickListener(view -> editServer());
        message.addView(change);
        errorPanel.addView(message);
        errorPanel.setVisibility(View.GONE);
        content.addView(errorPanel, new FrameLayout.LayoutParams(-1, -1));
    }

    private int dp(int value) {
        return Math.round(getResources().getDisplayMetrics().density * value);
    }

    private void createWebView() {
        web = new WebView(this);
        showedPage = false;
        web.setBackgroundColor(Color.rgb(11, 18, 32));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new ChimeraClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int progress) {
                if (view == web && errorPanel.getVisibility() != View.VISIBLE && progress > 0) {
                    loading.setIndeterminate(false);
                    loading.setProgress(progress);
                }
            }

            // "Import files" and other upload fields open Android's own file picker.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                Intent picker = params.createIntent();
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(picker, PICK_FILES);
                    return true;
                } catch (ActivityNotFoundException error) {
                    pendingFiles = null;
                    Toast.makeText(MainActivity.this, R.string.files_unavailable, Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });
        // Downloads from Chimera go through Android's download manager with the signed-in session.
        web.setDownloadListener((address, userAgent, disposition, mimeType, length) -> {
            if (!ServerOrigin.contains(server, address)) {
                Toast.makeText(this, R.string.download_in_browser, Toast.LENGTH_LONG).show();
                return;
            }
            String fileName = URLUtil.guessFileName(address, disposition, mimeType);
            download(URI.create(address), fileName, mimeType, getString(R.string.download_started, fileName));
        });
        content.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
    }

    private void loadHome() {
        if (server == null) {
            editServer();
            return;
        }
        loadPage(server);
    }

    private void loadPage(URI page) {
        retryPage = page;
        if (web == null) createWebView();
        errorPanel.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        startLoading();
        web.loadUrl(page.toASCIIString());
    }

    private void startLoading() {
        loading.setProgress(0);
        loading.setIndeterminate(true);
        loading.setVisibility(View.VISIBLE);
        if (!showedPage) loadingText.setVisibility(View.VISIBLE);
    }

    private void retryConnection() {
        if (retryPage != null && ServerOrigin.contains(server, retryPage.toString())) loadPage(retryPage);
        else loadHome();
    }

    private void editServer() {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(R.string.server_hint);
        input.setText(server == null ? "" : server.toASCIIString());
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(R.string.change_server).setView(input)
                .setNegativeButton(android.R.string.cancel, null).setPositiveButton(R.string.connect, null)
                .create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            URI next;
            try {
                next = ServerOrigin.configured(input.getText().toString());
            } catch (IllegalArgumentException error) {
                input.setError(getString(R.string.invalid_server));
                return;
            }
            dialog.dismiss();
            if (next.equals(server)) loadHome();
            else switchServer(next);
        }));
        dialog.show();
    }

    private void switchServer(URI next) {
        destroyWebView();
        WebStorage.getInstance().deleteAllData();
        CookieManager.getInstance().removeAllCookies(ignored -> {
            if (isFinishing() || isDestroyed()) return;
            CookieManager.getInstance().flush();
            server = next;
            getPreferences(MODE_PRIVATE).edit().putString(SERVER, next.toASCIIString()).apply();
            loadHome();
            checkForAppUpdate(false);
        });
    }

    private String installedVersion() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            return info.versionName == null ? "0.0.0" : info.versionName;
        } catch (Exception error) {
            return "0.0.0";
        }
    }

    private void checkForAppUpdate(boolean manual) {
        final URI targetServer = server;
        if (targetServer == null) return;
        final String current = installedVersion();
        Thread worker = new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                URI endpoint = ServerOrigin.androidLatest(targetServer);
                connection = (HttpURLConnection) endpoint.toURL().openConnection();
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(5000);
                connection.setReadTimeout(5000);
                connection.setInstanceFollowRedirects(false);
                if (connection.getResponseCode() != 200) {
                    if (manual) notifyUpdateToast(R.string.update_check_failed);
                    return;
                }
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[1024];
                int read;
                try (InputStream stream = connection.getInputStream()) {
                    while ((read = stream.read(chunk)) != -1) {
                        if (buffer.size() + read > 4096) throw new IllegalArgumentException("Oversized update manifest");
                        buffer.write(chunk, 0, read);
                    }
                }
                JSONObject manifest = new JSONObject(new String(buffer.toByteArray(), StandardCharsets.UTF_8));
                Object available = manifest.get("available");
                if (Boolean.FALSE.equals(available) && manifest.isNull("version") && manifest.isNull("downloadPath")) {
                    if (manual) notifyUpdateToast(R.string.update_unpublished);
                    return;
                }
                Object versionField = manifest.opt("version");
                Object pathField = manifest.opt("downloadPath");
                String latest = versionField instanceof String ? (String) versionField : null;
                String downloadPath = pathField instanceof String ? (String) pathField : null;
                URI downloadUri = ServerOrigin.verifiedAndroidDownload(targetServer, latest, downloadPath);
                if (!Boolean.TRUE.equals(available) || downloadUri == null || !ServerOrigin.validVersion(current)) {
                    if (manual) notifyUpdateToast(R.string.update_check_failed);
                    return;
                }
                if (ServerOrigin.isNewerVersion(current, latest)) {
                    runOnUiThread(() -> {
                        if (isFinishing() || isDestroyed() || !targetServer.equals(server)) return;
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle(R.string.update_title)
                                .setMessage(getString(R.string.update_message, latest, current))
                                .setNegativeButton(R.string.update_later, null)
                                .setPositiveButton(R.string.update_now, (dialog, which) -> startApkDownload(downloadUri, latest))
                                .show();
                    });
                } else if (manual) {
                    notifyUpdateToast(R.string.update_current);
                }
            } catch (Exception error) {
                if (manual) notifyUpdateToast(R.string.update_check_failed);
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "chimera-update-check");
        worker.setDaemon(true);
        worker.start();
    }

    private void notifyUpdateToast(int messageRes) {
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed()) {
                Toast.makeText(MainActivity.this, messageRes, Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void startApkDownload(URI downloadUri, String version) {
        download(downloadUri, "Chimera-Android-" + version + ".apk", "application/vnd.android.package-archive",
                getString(R.string.update_downloading, version));
    }

    private void download(URI downloadUri, String fileName, String mimeType, String startedText) {
        String cookie = CookieManager.getInstance().getCookie(downloadUri.toASCIIString());
        DownloadManager manager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        if (manager != null && cookie != null && !cookie.trim().isEmpty()) {
            try {
                DownloadManager.Request request = new DownloadManager.Request(Uri.parse(downloadUri.toASCIIString()));
                request.setTitle(fileName);
                if (mimeType != null && !mimeType.isEmpty()) request.setMimeType(mimeType);
                request.addRequestHeader("Cookie", cookie);
                request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                manager.enqueue(request);
                Toast.makeText(this, startedText, Toast.LENGTH_LONG).show();
                return;
            } catch (Exception ignored) {
                // Fall back to opening the download URL in the system browser.
            }
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(downloadUri.toASCIIString()))
                    .addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, R.string.browser_missing, Toast.LENGTH_SHORT).show();
        }
    }

    private void showError(int message) {
        loading.setVisibility(View.INVISIBLE);
        loadingText.setVisibility(View.GONE);
        if (web != null) web.setVisibility(View.INVISIBLE);
        errorTitle.setText(server == null ? R.string.setup_title : R.string.connection_title);
        errorMessage.setText(message);
        retry.setText(server == null ? R.string.change_server : R.string.retry_connection);
        change.setVisibility(server == null ? View.GONE : View.VISIBLE);
        errorPanel.setVisibility(View.VISIBLE);
    }

    private final class ChimeraClient extends WebViewClient {
        @Override
        public void doUpdateVisitedHistory(WebView view, String address, boolean isReload) {
            if (ServerOrigin.contains(server, address)) {
                URI page = URI.create(address);
                if ("/".equals(page.getPath()) && page.getRawQuery() == null) retryPage = page;
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (ServerOrigin.contains(server, uri.toString())) return false;
            if (!request.isForMainFrame()) return true;
            if (request.hasGesture() && "https".equalsIgnoreCase(uri.getScheme())
                    && uri.getHost() != null && uri.getUserInfo() == null) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException error) {
                    Toast.makeText(MainActivity.this, R.string.browser_missing, Toast.LENGTH_SHORT).show();
                }
            } else {
                showError(R.string.redirect_blocked);
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String address, android.graphics.Bitmap favicon) {
            if (!ServerOrigin.contains(server, address)) {
                view.stopLoading();
                showError(R.string.redirect_blocked);
            } else if (view == web && errorPanel.getVisibility() != View.VISIBLE) {
                startLoading();
            }
        }

        @Override
        public void onPageCommitVisible(WebView view, String address) {
            if (view == web && errorPanel.getVisibility() != View.VISIBLE && ServerOrigin.contains(server, address)) {
                showedPage = true;
                loadingText.setVisibility(View.GONE);
            }
        }

        @Override
        public void onPageFinished(WebView view, String address) {
            if (view == web && address.equals(view.getUrl())) {
                loading.setVisibility(View.INVISIBLE);
                loadingText.setVisibility(View.GONE);
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (ServerOrigin.contains(server, error.getUrl())) showError(R.string.tls_failed);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && errorPanel.getVisibility() != View.VISIBLE) {
                showError(R.string.connection_failed);
            }
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
            if (view == web && request.isForMainFrame() && error.getStatusCode() >= 500) showError(R.string.server_failed);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            destroyWebView();
            showError(R.string.connection_failed);
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != PICK_FILES) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        ValueCallback<Uri[]> callback = pendingFiles;
        pendingFiles = null;
        if (callback == null) return;
        Uri[] files = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                files = new Uri[clip.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                files = new Uri[] { data.getData() };
            }
        }
        callback.onReceiveValue(files);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Coming back after the network or the server was away tries again by itself.
        if (server != null && errorPanel != null && errorPanel.getVisibility() == View.VISIBLE) retryConnection();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        if (web != null && server != null) {
            web.saveState(state);
            state.putString(INSTANCE_SERVER, server.toASCIIString());
            if (retryPage != null) state.putString(INSTANCE_PAGE, retryPage.toASCIIString());
        }
        super.onSaveInstanceState(state);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack() && errorPanel.getVisibility() != View.VISIBLE) web.goBack();
        else super.onBackPressed();
    }

    private void destroyWebView() {
        if (web == null) return;
        web.stopLoading();
        content.removeView(web);
        web.destroy();
        web = null;
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        destroyWebView();
        super.onDestroy();
    }
}
