package com.akm.keyvault;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.fragment.app.FragmentActivity;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 密钥库 · 原生外壳
 *
 * 设计要点：
 * 1. 前端 HTML 全部打包在 assets 内，通过自定义拦截器以
 *    https://appassets.androidplatform.net/ 提供。
 *    这样页面处于「安全上下文」，Web Crypto (crypto.subtle) 才可用——
 *    用 file:// 加载时 subtle 会缺失，PBKDF2/AES 全部失效。
 * 2. 不申请 INTERNET 权限，应用完全离线。
 * 3. 自动备份写入公共 Download/KeyVault/，通过 MediaStore 完成，
 *    Android 10+ 无需任何存储权限。
 */
public class MainActivity extends FragmentActivity {

    /** 前端页面的自定义源，必须是 https 才能拿到安全上下文 */
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String ENTRY = "index.html";

    private static final String BACKUP_DIR = "KeyVault";
    private static final String AUTO_BACKUP_NAME = "auto-backup.json";

    /** GitHub Releases 页面，用户在此手动下载最新 APK 覆盖安装（保持零权限） */
    private static final String RELEASES_URL = "https://github.com/blackcv587/APIWarehouse/releases";

    private static final int REQ_PICK_FILE = 1001;

    private WebView webView;
    private long lastBackPress = 0L;
    private BiometricHelper biometric;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 防窥：禁止截屏 / 录屏 / 最近任务缩略图
        getWindow().setFlags(
                WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE
        );

        setupBars();

        webView = new WebView(this);
        webView.setBackgroundColor(Color.TRANSPARENT);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings s = webView.getSettings();
        // lint 会警告 setJavaScriptEnabled 的 XSS 风险。此处属受控场景：
        //  1) 只加载 APK 内固定 assets（拦截器拒绝一切非自有源）；
        //  2) 无 INTERNET 权限，无外部内容可注入；
        //  3) 前端所有用户数据渲染均经 esc() 转义。
        // 该应用本身就是 JS 应用（Web Crypto 做加密），必须开启。
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);              // localStorage —— 加密库就存这儿
        s.setAllowFileAccess(false);               // 不需要 file://
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE); // 资源都在本地，禁止缓存旧版本
        s.setBlockNetworkLoads(true);              // 双保险：彻底断网
        s.setSafeBrowsingEnabled(false);           // 无外部内容，不需要

        webView.setWebViewClient(new AssetClient());
        webView.addJavascriptInterface(new Bridge(), "AKMBridge");

        biometric = new BiometricHelper(this);

        setContentView(webView);
        webView.loadUrl(ORIGIN + "/" + ENTRY);
    }

    /* =========================================================
       状态栏 / 导航栏：让页面内容延伸到系统栏下
       ========================================================= */
    private void setupBars() {
        Window w = getWindow();
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        w.setStatusBarContrastEnforced(false);
        w.setNavigationBarContrastEnforced(false);
        applyBarIconMode(!isSystemDark());
    }

    /** 浅色主题 → 系统栏图标用深色；深色主题 → 用浅色 */
    private void applyBarIconMode(boolean lightBackground) {
        View dv = getWindow().getDecorView();
        int flags = dv.getSystemUiVisibility();
        if (lightBackground) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        } else {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        dv.setSystemUiVisibility(flags);
    }

    private boolean isSystemDark() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // 系统深浅色切换后通知前端重新应用主题
        applyBarIconMode(!isSystemDark());
        if (webView != null) {
            webView.evaluateJavascript(
                    "window.AKM_onSystemThemeChanged&&window.AKM_onSystemThemeChanged()", null);
        }
    }

    /* =========================================================
       assets → https 源的资源拦截
       ========================================================= */
    private class AssetClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return null;

            // 除自有源外，一律拒绝（没有网络权限，这里只是防御性处理）
            if (!ORIGIN.equals(uri.getScheme() + "://" + uri.getHost())) {
                return deny();
            }

            String path = uri.getPath();
            if (path == null || path.equals("/")) path = "/" + ENTRY;
            if (path.startsWith("/")) path = path.substring(1);

            // 防目录穿越
            if (path.contains("..")) return deny();

            try {
                InputStream in = getAssets().open(path);
                WebResourceResponse resp = new WebResourceResponse(
                        mimeOf(path), "utf-8", 200, "OK", noCacheHeaders(), in);
                return resp;
            } catch (Exception e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                        noCacheHeaders(), null);
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return true;
            String origin = uri.getScheme() + "://" + uri.getHost();
            if (ORIGIN.equals(origin)) return false;

            // 外部链接（网站地址）交给系统浏览器，绝不在内嵌 WebView 里打开
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, uri);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception e) {
                toastOnUi("没有可以打开该链接的应用");
            }
            return true;
        }
    }

    private Map<String, String> noCacheHeaders() {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store, no-cache, must-revalidate");
        h.put("Pragma", "no-cache");
        return h;
    }

    private WebResourceResponse deny() {
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden",
                noCacheHeaders(), null);
    }

    private String mimeOf(String path) {
        String p = path.toLowerCase(java.util.Locale.ROOT);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    /* =========================================================
       JS 桥
       ========================================================= */
    private class Bridge {

        /** 保存到 公共下载/KeyVault/ 。成功返回 "OK:相对路径"，失败返回 "ERR:原因" */
        @JavascriptInterface
        public String saveFile(String filename, String b64) {
            try {
                byte[] data = Base64.decode(b64, Base64.DEFAULT);
                String safe = sanitize(filename);
                String shown = writeToDownloads(safe, data);
                if (shown == null) return "ERR:写入失败";
                return "OK:" + shown;
            } catch (Exception e) {
                return "ERR:" + e.getClass().getSimpleName();
            }
        }

        /** 每次数据变更后自动覆盖备份，返回 "OK:路径" / "ERR:原因" */
        @JavascriptInterface
        public String autoBackup(String b64) {
            try {
                byte[] data = Base64.decode(b64, Base64.DEFAULT);
                String shown = writeToDownloads(AUTO_BACKUP_NAME, data);
                if (shown == null) return "ERR:写入失败";
                return "OK:" + shown;
            } catch (Exception e) {
                return "ERR:" + e.getClass().getSimpleName();
            }
        }

        /** 读取自动备份原文（base64），不存在返回空串 */
        @JavascriptInterface
        public String readAutoBackup() {
            try {
                ContentResolver cr = getContentResolver();
                Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                String relPath = Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR + "/";
                Uri target = null;
                String[] proj = {MediaStore.Downloads._ID, MediaStore.Downloads.SIZE};
                try (Cursor c = cr.query(collection, proj,
                        MediaStore.Downloads.DISPLAY_NAME + "=? AND "
                                + MediaStore.Downloads.RELATIVE_PATH + "=?",
                        new String[]{AUTO_BACKUP_NAME, relPath},
                        MediaStore.Downloads.DATE_MODIFIED + " DESC")) {
                    if (c != null && c.moveToFirst()) {
                        target = android.content.ContentUris.withAppendedId(collection, c.getLong(0));
                    }
                }
                if (target == null) return "";

                try (InputStream in = cr.openInputStream(target)) {
                    if (in == null) return "";
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                }
            } catch (Exception e) {
                return "";
            }
        }

        /** 打开系统文件选择器导入备份 */
        @JavascriptInterface
        public void pickFile() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_MIME_TYPES,
                            new String[]{"application/json", "text/plain", "application/octet-stream"});
                    startActivityForResult(i, REQ_PICK_FILE);
                } catch (Exception e) {
                    toastOnUi("无法打开文件选择器");
                }
            });
        }

        /** 用系统浏览器打开网站 */
        @JavascriptInterface
        public void openUrl(String url) {
            if (url == null) return;
            final String u = url.trim();
            if (!u.startsWith("http://") && !u.startsWith("https://")) return;
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(u));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Exception e) {
                    toastOnUi("没有可以打开该链接的应用");
                }
            });
        }

        /** 前端切换主题时同步系统栏图标明暗 */
        @JavascriptInterface
        public void setStatusBar(boolean darkTheme) {
            runOnUiThread(() -> applyBarIconMode(!darkTheme));
        }

        /** 前端询问系统是否深色（用于「跟随系统」） */
        @JavascriptInterface
        public boolean isSystemDark() {
            return isSystemDark();
        }

        /** 返回当前版本名，前端用于「关于」与「检查更新」展示 */
        @JavascriptInterface
        public String getVersion() {
            try {
                return getPackageManager()
                        .getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "1.0";
            }
        }

        /** 打开 GitHub Releases 页面，用户手动下载最新 APK 覆盖安装 */
        @JavascriptInterface
        public void openReleases() {
            openUrl(RELEASES_URL);
        }

        /* ================= 指纹 ================= */

        /**
         * 指纹状态查询。
         * 返回 "enabled:1|available:0" 形式：
         *   enabled   0/1 —— 是否已启用（已缓存加密主密码）
         *   available 0=可用, 11=无硬件, 12=未录入, 其他=不可用
         */
        @JavascriptInterface
        public String biometricStatus() {
            int enabled = biometric.isEnabled() ? 1 : 0;
            int available = biometric.canAuthenticate();
            return "enabled:" + enabled + "|available:" + available;
        }

        /** 启用指纹：加密并缓存主密码（先弹指纹验证） */
        @JavascriptInterface
        public void biometricEnable(final String masterPassword) {
            if (masterPassword == null || masterPassword.isEmpty()) {
                callJs("window.AKM_onBiometricEnable(false, -1, '主密码为空')");
                return;
            }
            biometric.enable(masterPassword, new BiometricHelper.Listener() {
                @Override public void onEnableSuccess() {
                    callJs("window.AKM_onBiometricEnable(true, 0, '')");
                }
                @Override public void onUnlockSuccess(String pwd) {
                    callJs("window.AKM_onBiometricEnable(true, 0, '')");
                }
                @Override public void onCancelled() {
                    callJs("window.AKM_onBiometricEnable(false, 1, '已取消')");
                }
                @Override public void onError(int code, String message) {
                    callJs("window.AKM_onBiometricEnable(false, " + code + ", "
                            + JsUtil.quote(message) + ")");
                }
            });
        }

        /** 指纹解锁：验证通过后把主密码回传给前端 */
        @JavascriptInterface
        public void biometricUnlock() {
            biometric.unlock(new BiometricHelper.Listener() {
                @Override public void onUnlockSuccess(String pwd) {
                    callJs("window.AKM_onBiometricUnlock(true, "
                            + JsUtil.quote(pwd) + ")");
                }
                @Override public void onEnableSuccess() {}
                @Override public void onCancelled() {
                    callJs("window.AKM_onBiometricUnlock(false, '')");
                }
                @Override public void onError(int code, String message) {
                    callJs("window.AKM_onBiometricUnlock(false, '')");
                    callJs("window.AKM_onNativeMsg(" + JsUtil.quote(
                            code == -2 ? "指纹已变更，请用主密码登录后重新开启"
                                    : ("指纹解锁失败：" + message)) + ")");
                }
            });
        }

        /** 关闭指纹：清除缓存的加密主密码与密钥 */
        @JavascriptInterface
        public void biometricDisable() {
            biometric.disable();
            callJs("window.AKM_onBiometricDisabled()");
        }
    }

    /* =========================================================
       MediaStore 写入（Android 10+ 零权限）
       ========================================================= */
    private String writeToDownloads(String displayName, byte[] data) {
        ContentResolver cr = getContentResolver();
        Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        String relPath = Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR + "/";

        try {
            // 同名旧文件先删除，保证目录里只有一份最新副本
            Uri existing = null;
            try (Cursor c = cr.query(collection, new String[]{MediaStore.Downloads._ID},
                    MediaStore.Downloads.DISPLAY_NAME + "=? AND "
                            + MediaStore.Downloads.RELATIVE_PATH + "=?",
                    new String[]{displayName, relPath}, null)) {
                if (c != null && c.moveToFirst()) {
                    existing = android.content.ContentUris.withAppendedId(collection, c.getLong(0));
                }
            }
            if (existing != null) {
                try { cr.delete(existing, null, null); } catch (Exception ignored) {}
            }

            ContentValues cv = new ContentValues();
            cv.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
            cv.put(MediaStore.Downloads.MIME_TYPE,
                    displayName.endsWith(".json") ? "application/json" : "application/octet-stream");
            cv.put(MediaStore.Downloads.RELATIVE_PATH, relPath);
            cv.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri target = cr.insert(collection, cv);
            if (target == null) return null;

            try (OutputStream os = cr.openOutputStream(target)) {
                if (os == null) {
                    cr.delete(target, null, null);
                    return null;
                }
                os.write(data);
                os.flush();
            }

            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            cr.update(target, done, null, null);

            return "Download/" + BACKUP_DIR + "/" + displayName;
        } catch (Exception e) {
            return null;
        }
    }

    private String sanitize(String name) {
        if (name == null || name.trim().isEmpty()) return "backup.json";
        String s = name.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        if (s.length() > 90) {
            int dot = s.lastIndexOf('.');
            String ext = dot > 0 ? s.substring(dot) : "";
            s = s.substring(0, 90 - ext.length()) + ext;
        }
        return s;
    }

    /* =========================================================
       文件选择回调
       ========================================================= */
    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_FILE) return;

        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            callJs("window.AKM_onPickCancel&&window.AKM_onPickCancel()");
            return;
        }
        Uri uri = data.getData();
        try {
            ContentResolver cr = getContentResolver();
            byte[] bytes;
            try (InputStream in = cr.openInputStream(uri)) {
                if (in == null) throw new Exception("no stream");
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                bytes = bos.toByteArray();
            }
            if (bytes.length == 0) {
                toastOnUi("文件是空的");
                return;
            }
            if (bytes.length > 8 * 1024 * 1024) {
                toastOnUi("文件过大（超过 8MB）");
                return;
            }
            String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
            callJs("window.AKM_onPick&&window.AKM_onPick(" + com.akm.keyvault.JsUtil.quote(b64) + ")");
        } catch (Exception e) {
            toastOnUi("读取文件失败");
        }
    }

    /* =========================================================
       返回键：面板打开时先关面板
       ========================================================= */
    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        // 防止连击导致回调叠加
        long now = System.currentTimeMillis();
        if (now - lastBackPress < 260) return;
        lastBackPress = now;

        webView.evaluateJavascript(
                "(function(){try{return (window.AKM_hasOpenSheet&&window.AKM_hasOpenSheet())?'1':'0'}catch(e){return '0'}})()",
                value -> {
                    if (value != null && value.contains("1")) {
                        webView.evaluateJavascript(
                                "window.AKM_closeSheet&&window.AKM_closeSheet()", null);
                    } else {
                        // 退到后台而非销毁，回来时由前端自动锁定逻辑接管
                        moveTaskToBack(true);
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("AKMBridge");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /* =========================================================
       工具
       ========================================================= */
    private void callJs(final String js) {
        if (webView == null) return;
        webView.post(() -> {
            if (webView != null) webView.evaluateJavascript(js, null);
        });
    }

    private void toastOnUi(final String msg) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
    }
}
