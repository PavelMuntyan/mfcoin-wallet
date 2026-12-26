package life.mf.wallet;

import androidx.fragment.app.FragmentActivity;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewClientCompat;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;

public final class MainActivity extends FragmentActivity {
    private static final String WALLET_ORIGIN = "https://appassets.androidplatform.net/assets/";
    // D-09: as BACKGROUND_LOCK_MS in src/web/background-lock.ts. Kept here too, because the WebView
    // does not always report the page hidden and its timers sleep with the app.
    private static final long BACKGROUND_LOCK_MS = 60_000;
    // The wallet theme colours (--bg in public/styles.css).
    private static final int DARK_BACKGROUND = Color.rgb(11, 13, 10);
    private static final int LIGHT_BACKGROUND = Color.rgb(243, 245, 237);
    private static final String SHELL_PREFERENCES = "mfcoin.shell.v1";
    private static final String LIGHT_THEME = "lightTheme";
    private boolean lightTheme;
    private long backgroundSince = -1;
    private FrameLayout rootView;
    private WebView webView;
    private WebViewAssetLoader assetLoader;
    private AndroidShell shell;
    private BiometricUnlock biometric;
    private float baseFontScale = 1f;
    private int baseTextZoom = 100;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        lightTheme = getSharedPreferences(SHELL_PREFERENCES, Context.MODE_PRIVATE).getBoolean(LIGHT_THEME, false);

        rootView = new FrameLayout(this);
        webView = new WebView(this);
        biometric = new BiometricUnlock(this, webView);
        webView.addJavascriptInterface(biometric, "MFCoinBiometric");
        shell = new AndroidShell(this, webView);
        webView.addJavascriptInterface(shell, "MFCoinAndroid");
        // The wallet password must not end up in Google Password Manager or another autofill
        // service: the WebView and everything in it is excluded from Android autofill.
        webView.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        rootView.addView(webView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setSaveFormData(false);
        settings.setAllowFileAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setSafeBrowsingEnabled(true);
        WebView.setWebContentsDebuggingEnabled(false);
        baseFontScale = getResources().getConfiguration().fontScale;
        baseTextZoom = settings.getTextZoom();

        assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClientCompat() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                final String url = request.getUrl().toString();
                if (url.startsWith(WALLET_ORIGIN)) return false;
                if (url.startsWith("https://")) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (ActivityNotFoundException ignored) {
                    }
                }
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            rootView.setOnApplyWindowInsetsListener((view, insets) -> {
                applySystemBarInsets();
                return insets;
            });
        } else {
            rootView.setFitsSystemWindows(true);
        }
        setContentView(rootView);
        applyTheme(lightTheme);
        rootView.requestApplyInsets();
        rootView.post(this::applySystemBarInsets);

        if (savedInstanceState == null) {
            webView.loadUrl(WALLET_ORIGIN + "index.html");
        } else {
            webView.restoreState(savedInstanceState);
        }
    }

    // Called with the wallet theme from the page (AndroidShell.setTheme) and remembered, so the
    // next start opens with the same colours. On Android 15+ the app is drawn edge to edge and
    // the bar colours are ignored: the root view behind the bars carries the colour there.
    void applyTheme(boolean light) {
        if (light != lightTheme) {
            lightTheme = light;
            getSharedPreferences(SHELL_PREFERENCES, Context.MODE_PRIVATE).edit().putBoolean(LIGHT_THEME, light).apply();
        }
        int color = light ? LIGHT_BACKGROUND : DARK_BACKGROUND;
        getWindow().setBackgroundDrawable(new ColorDrawable(color));
        if (rootView != null) rootView.setBackgroundColor(color);
        if (webView != null) webView.setBackgroundColor(color);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            getWindow().setStatusBarColor(color);
            getWindow().setNavigationBarColor(color);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                int bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(light ? bars : 0, bars);
            }
        } else {
            View decor = getWindow().getDecorView();
            int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(light ? decor.getSystemUiVisibility() | flags : decor.getSystemUiVisibility() & ~flags);
        }
    }

    private void applySystemBarInsets() {
        if (rootView == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        WindowInsets insets = rootView.getRootWindowInsets();
        if (insets == null) return;
        Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        rootView.setPadding(bars.left, bars.top, bars.right, bars.bottom);
    }

    // The manifest keeps the activity (and so the unlocked wallet and any filled form) across
    // rotation, window resizing, dark mode, font size, language and display size changes. The
    // wallet theme is the app's own, so only the font size and the system bars need updating.
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (webView != null && baseFontScale > 0) {
            webView.getSettings().setTextZoom(Math.round(baseTextZoom * newConfig.fontScale / baseFontScale));
        }
        applyTheme(lightTheme);
        if (rootView != null) {
            rootView.requestApplyInsets();
            rootView.post(this::applySystemBarInsets);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onStop() {
        backgroundSince = SystemClock.elapsedRealtime();
        // A prompt left open while the app is away may never answer; close it and tell the page.
        if (biometric != null) biometric.cancelActive();
        super.onStop();
    }

    @Override
    protected void onStart() {
        super.onStart();
        // elapsedRealtime counts deep sleep too. The page decides: it reloads (and so asks for
        // the password) only when a vault is unlocked.
        if (webView != null && backgroundSince >= 0 && SystemClock.elapsedRealtime() - backgroundSince >= BACKGROUND_LOCK_MS) {
            webView.evaluateJavascript("window.mfcoinBackgroundLock && window.mfcoinBackgroundLock()", null);
        }
        backgroundSince = -1;
        // D-08: the 30 s clipboard timer does not run while the phone sleeps.
        if (shell != null) shell.clearExpiredSecret();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) webView.destroy();
        super.onDestroy();
    }
}
