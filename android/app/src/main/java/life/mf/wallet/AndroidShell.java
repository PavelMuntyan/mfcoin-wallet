package life.mf.wallet;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/** Small native helpers for the wallet page, exposed to it as window.MFCoinAndroid. */
public final class AndroidShell {
    private static final String WALLET_ORIGIN = "https://appassets.androidplatform.net/assets/";
    // D-08: as SECRET_CLIPBOARD_MS in src/ui/clipboard.ts.
    static final long SECRET_CLIPBOARD_MS = 30_000;
    // ClipDescription.EXTRA_IS_SENSITIVE on Android 13+; the same key is honoured by keyboards before 13.
    private static final String EXTRA_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE";

    private final MainActivity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private byte[] secretDigest;
    private long secretExpiresAt = -1;
    private final Runnable clearWhenDue = this::clearExpiredSecret;

    AndroidShell(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    /** Copies a seed phrase or key marked sensitive and empties the clipboard after 30 s. */
    @JavascriptInterface
    public void copySensitive(String text) {
        if (text == null || text.isEmpty()) return;
        mainHandler.post(() -> {
            if (!fromWallet()) return;
            ClipboardManager clipboard = clipboard();
            if (clipboard == null) return;
            ClipData clip = ClipData.newPlainText("MFCoin Wallet secret", text);
            PersistableBundle extras = new PersistableBundle();
            extras.putBoolean(Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? ClipDescription.EXTRA_IS_SENSITIVE : EXTRA_IS_SENSITIVE, true);
            clip.getDescription().setExtras(extras);
            clipboard.setPrimaryClip(clip);
            secretDigest = digest(text);
            // elapsedRealtime keeps counting in deep sleep; the Handler clock does not, so
            // MainActivity also calls clearExpiredSecret() when the app comes back.
            secretExpiresAt = SystemClock.elapsedRealtime() + SECRET_CLIPBOARD_MS;
            mainHandler.removeCallbacks(clearWhenDue);
            mainHandler.postDelayed(clearWhenDue, SECRET_CLIPBOARD_MS);
        });
    }

    /** Empties the clipboard now if it still holds the copied secret. */
    @JavascriptInterface
    public void clearSensitive() {
        mainHandler.post(() -> clearSecret(true));
    }

    /** The wallet page reports its theme ("light" or "dark"); the system bars follow it. */
    @JavascriptInterface
    public void setTheme(String theme) {
        if (!"light".equals(theme) && !"dark".equals(theme)) return;
        mainHandler.post(() -> {
            if (fromWallet()) activity.applyTheme("light".equals(theme));
        });
    }

    /** Called on the main thread when the app returns to the foreground. */
    void clearExpiredSecret() {
        clearSecret(false);
    }

    private void clearSecret(boolean now) {
        if (secretDigest == null) return;
        if (!now && SystemClock.elapsedRealtime() < secretExpiresAt) return;
        mainHandler.removeCallbacks(clearWhenDue);
        ClipboardManager clipboard = clipboard();
        if (clipboard != null && stillSecret(clipboard)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try {
                    clipboard.clearPrimaryClip();
                } catch (RuntimeException ignored) {
                    clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
                }
            } else {
                clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
            }
        }
        Arrays.fill(secretDigest, (byte) 0);
        secretDigest = null;
        secretExpiresAt = -1;
    }

    // Something the user copied later is left alone. If Android does not let us read the
    // clipboard (app in the background on Android 10+), it is emptied to be safe.
    private boolean stillSecret(ClipboardManager clipboard) {
        ClipData clip;
        try {
            clip = clipboard.getPrimaryClip();
        } catch (RuntimeException unreadable) {
            return true;
        }
        if (clip == null || clip.getItemCount() == 0) return true;
        CharSequence current = clip.getItemAt(0).getText();
        if (current == null) return false;
        byte[] currentDigest = digest(current.toString());
        boolean same = MessageDigest.isEqual(currentDigest, secretDigest);
        Arrays.fill(currentDigest, (byte) 0);
        return same;
    }

    private ClipboardManager clipboard() {
        return (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
    }

    private boolean fromWallet() {
        String url = webView.getUrl();
        return url != null && url.startsWith(WALLET_ORIGIN);
    }

    private static byte[] digest(String text) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        } catch (Exception impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
