package life.mf.wallet;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.fragment.app.FragmentActivity;

import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.concurrent.Executor;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class BiometricUnlock {
    private static final String WALLET_ORIGIN = "https://appassets.androidplatform.net/assets/";
    private static final String KEY_ALIAS = "mfcoin.wallet.unlock.v1";
    private static final String PREFERENCES = "mfcoin.biometric.v1";
    private static final String CIPHERTEXT = "ciphertext";
    private static final String IV = "iv";

    private final FragmentActivity activity;
    private final WebView webView;
    private final SharedPreferences preferences;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Executor mainExecutor = command -> mainHandler.post(command);
    // The one prompt on screen. If it goes away without an answer, the page is told it was
    // cancelled, so it does not wait for a callback that never comes.
    private BiometricPrompt activePrompt;
    private String activeCallbackId;

    public BiometricUnlock(FragmentActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        this.preferences = activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    @JavascriptInterface
    public String getStatus() throws JSONException {
        int status = BiometricManager.from(activity).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        JSONObject result = new JSONObject();
        result.put("available", status == BiometricManager.BIOMETRIC_SUCCESS);
        result.put("enabled", preferences.contains(CIPHERTEXT) && preferences.contains(IV) && getSecretKey() != null);
        return result.toString();
    }

    @JavascriptInterface
    public void enable(String password, String callbackId) {
        if (!validCallback(callbackId) || password == null || password.length() < 10) {
            complete(callbackId, error("A verified wallet password is required"));
            return;
        }
        mainHandler.post(() -> {
            try {
                deleteKey();
                createSecretKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, getSecretKey());
                authenticate(callbackId, cipher, password, true);
            } catch (Exception error) {
                complete(callbackId, error("Biometric unlock could not be configured"));
            }
        });
    }

    @JavascriptInterface
    public void unlock(String callbackId) {
        if (!validCallback(callbackId)) return;
        mainHandler.post(() -> {
            try {
                String ciphertext = preferences.getString(CIPHERTEXT, null);
                String iv = preferences.getString(IV, null);
                SecretKey key = getSecretKey();
                if (ciphertext == null || iv == null || key == null) throw new IllegalStateException("Biometric unlock is not enabled");
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
                authenticate(callbackId, cipher, ciphertext, false);
            } catch (Exception error) {
                complete(callbackId, error("Biometric unlock is unavailable. Use your wallet password"));
            }
        });
    }

    @JavascriptInterface
    public void disable() {
        mainHandler.post(this::clearCredential);
    }

    @JavascriptInterface
    public void cancel() {
        mainHandler.post(this::cancelActive);
    }

    /** Main thread: closes the prompt on screen (if any) and answers its request as cancelled. */
    void cancelActive() {
        if (activeCallbackId == null) return;
        String callbackId = activeCallbackId;
        BiometricPrompt prompt = activePrompt;
        activeCallbackId = null;
        activePrompt = null;
        if (prompt != null) {
            try {
                prompt.cancelAuthentication();
            } catch (RuntimeException ignored) {
            }
        }
        complete(callbackId, error("Biometric authentication was cancelled. Use your wallet password"));
    }

    private boolean finish(String callbackId) {
        if (!callbackId.equals(activeCallbackId)) return false;
        activeCallbackId = null;
        activePrompt = null;
        return true;
    }

    private void authenticate(String callbackId, Cipher cipher, String value, boolean enabling) {
        cancelActive();
        BiometricPrompt prompt = new BiometricPrompt(activity, mainExecutor, new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationError(int errorCode, CharSequence errString) {
                if (!finish(callbackId)) return;
                String message = errorCode == BiometricPrompt.ERROR_LOCKOUT || errorCode == BiometricPrompt.ERROR_LOCKOUT_PERMANENT
                    ? "Too many biometric attempts. Use your wallet password"
                    : "Biometric authentication was cancelled. Use your wallet password";
                complete(callbackId, error(message));
            }

            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                if (!finish(callbackId)) return;
                try {
                    byte[] output;
                    if (enabling) {
                        byte[] plaintext = value.getBytes(StandardCharsets.UTF_8);
                        output = cipher.doFinal(plaintext);
                        Arrays.fill(plaintext, (byte) 0);
                        preferences.edit()
                            .putString(CIPHERTEXT, Base64.encodeToString(output, Base64.NO_WRAP))
                            .putString(IV, Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                            .apply();
                        complete(callbackId, success(null));
                    } else {
                        byte[] plaintext = cipher.doFinal(Base64.decode(value, Base64.NO_WRAP));
                        String password = new String(plaintext, StandardCharsets.UTF_8);
                        Arrays.fill(plaintext, (byte) 0);
                        complete(callbackId, success(password));
                    }
                } catch (Exception error) {
                    clearCredential();
                    complete(callbackId, error("Biometric credentials changed. Enable biometric unlock again with your password"));
                }
            }
        });
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(enabling ? "Enable biometric unlock" : "Unlock MFCoin Wallet")
            .setSubtitle(enabling ? "Confirm your biometrics to protect the encrypted wallet credential" : "Use your fingerprint or supported face unlock")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText("Use password")
            .setConfirmationRequired(true)
            .build();
        activeCallbackId = callbackId;
        activePrompt = prompt;
        prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
    }

    private void createSecretKey() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec specification = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setUserAuthenticationValidityDurationSeconds(-1)
            .setInvalidatedByBiometricEnrollment(true)
            .build();
        generator.init(specification);
        generator.generateKey();
    }

    private SecretKey getSecretKey() {
        try {
            KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
            keyStore.load(null);
            return (SecretKey) keyStore.getKey(KEY_ALIAS, null);
        } catch (Exception error) {
            return null;
        }
    }

    private void clearCredential() {
        preferences.edit().clear().apply();
        deleteKey();
    }

    private void deleteKey() {
        try {
            KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
            keyStore.load(null);
            keyStore.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {
        }
    }

    private boolean validCallback(String callbackId) {
        return callbackId != null && callbackId.matches("bio-[a-z0-9-]{1,64}");
    }

    private JSONObject success(String password) throws JSONException {
        JSONObject result = new JSONObject();
        result.put("ok", true);
        if (password != null) result.put("password", password);
        return result;
    }

    private JSONObject error(String message) {
        try {
            JSONObject result = new JSONObject();
            result.put("ok", false);
            result.put("error", message);
            return result;
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void complete(String callbackId, JSONObject result) {
        if (!validCallback(callbackId)) return;
        mainHandler.post(() -> {
            if (webView.getUrl() == null || !webView.getUrl().startsWith(WALLET_ORIGIN)) return;
            String script = "globalThis.MFCoinBiometricCallback(" + JSONObject.quote(callbackId) + "," + JSONObject.quote(result.toString()) + ")";
            webView.evaluateJavascript(script, null);
        });
    }
}
