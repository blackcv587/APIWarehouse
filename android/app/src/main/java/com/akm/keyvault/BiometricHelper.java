package com.akm.keyvault;

import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.fragment.app.FragmentActivity;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.Executor;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 生物识别（指纹 / 人脸）辅助器。
 *
 * 设计核心：指纹本身不能当密码用——它是「快速解锁」的钥匙。
 * 真正的密钥仍是用户主密码，我们只是把主密码用一把「必须本人指纹认证
 * 才能使用」的 AES 密钥加密后缓存起来，验证指纹成功后解出主密码，
 * 再交回前端走既有的主密码解密流程。
 *
 * 安全要点：
 * 1. 密钥生成于 Android Keystore，永不离开安全硬件；
 * 2. setUserAuthenticationRequired(true)：每次用这把钥匙都要本人认证；
 * 3. setInvalidatedByBiometricEnrollment(true)：一旦增删指纹，密钥立即作废，
 *    防止他人录入指纹后解锁，此时要求重新用主密码登录并重开指纹。
 */
public class BiometricHelper {

    private static final String KEY_ALIAS = "keyvault_biometric_key";
    private static final String PREFS_NAME = "keyvault_biometric";
    private static final String PREF_CIPHERTEXT = "ciphertext";
    private static final String PREF_IV = "iv";

    private final FragmentActivity activity;

    /** 回调：主线程执行 */
    public interface Listener {
        void onUnlockSuccess(String masterPassword);
        void onEnableSuccess();
        void onCancelled();
        /** code：-1 通用错误；-2 指纹变更导致密钥失效，需重开 */
        void onError(int code, String message);
    }

    public BiometricHelper(FragmentActivity activity) {
        this.activity = activity;
    }

    private final Executor mainExecutor = new HandlerExecutor();

    private static class HandlerExecutor implements Executor {
        private final Handler handler = new Handler(Looper.getMainLooper());
        @Override public void execute(Runnable command) { handler.post(command); }
    }

    private SharedPreferences prefs() {
        return activity.getSharedPreferences(PREFS_NAME, android.content.Context.MODE_PRIVATE);
    }

    /* =========================================================
       状态查询
       ========================================================= */

    /** 是否已启用（已缓存加密的主密码） */
    public boolean isEnabled() {
        return prefs().contains(PREF_CIPHERTEXT);
    }

    /**
     * 设备生物识别可用性。
     * 返回 0 = 可用且已录入；11 = 无硬件；12 = 未录入；其他 = 不可用
     */
    public int canAuthenticate() {
        try {
            BiometricManager bm = BiometricManager.from(activity);
            int r;
            if (Build.VERSION.SDK_INT >= 30) {
                r = bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
            } else {
                r = bm.canAuthenticate();
            }
            // 归一化：0=可用；其余映射为稳定语义
            if (r == BiometricManager.BIOMETRIC_SUCCESS) return 0;
            if (r == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE) return 11;
            if (r == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED) return 12;
            return r;
        } catch (Exception e) {
            return 11;
        }
    }

    /* =========================================================
       Keystore 密钥
       ========================================================= */

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return (SecretKey) ks.getKey(KEY_ALIAS, null);
        }
        KeyGenerator kg = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true)
                .setInvalidatedByBiometricEnrollment(true)
                .build());
        return kg.generateKey();
    }

    private void deleteKey() {
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {}
    }

    /* =========================================================
       启用：加密并缓存主密码
       ========================================================= */

    public void enable(String masterPassword, final Listener listener) {
        try {
            final SecretKey key = getOrCreateKey();
            final Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            final byte[] iv = cipher.getIV();

            BiometricPrompt prompt = new BiometricPrompt(activity, mainExecutor,
                    new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    try {
                        Cipher c = result.getCryptoObject().getCipher();
                        byte[] ct = c.doFinal(masterPassword.getBytes(StandardCharsets.UTF_8));
                        prefs().edit()
                                .putString(PREF_CIPHERTEXT, Base64.encodeToString(ct, Base64.NO_WRAP))
                                .putString(PREF_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
                                .apply();
                        listener.onEnableSuccess();
                    } catch (Exception e) {
                        listener.onError(-1, e.getClass().getSimpleName());
                    }
                }

                @Override
                public void onAuthenticationError(int errorCode, CharSequence errString) {
                    if (errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                            || errorCode == BiometricPrompt.ERROR_USER_CANCELED
                            || errorCode == BiometricPrompt.ERROR_CANCELED) {
                        listener.onCancelled();
                    } else {
                        listener.onError(-1, String.valueOf(errString));
                    }
                }
            });

            BiometricPrompt.PromptInfo info = buildPromptInfo("启用指纹解锁", "验证指纹以安全保存你的主密码");
            prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
        } catch (Exception e) {
            listener.onError(-1, e.getClass().getSimpleName());
        }
    }

    /* =========================================================
       解锁：解密缓存的主密码
       ========================================================= */

    public void unlock(final Listener listener) {
        try {
            String ctB64 = prefs().getString(PREF_CIPHERTEXT, null);
            String ivB64 = prefs().getString(PREF_IV, null);
            if (ctB64 == null || ivB64 == null) {
                listener.onError(-1, "指纹尚未启用");
                return;
            }
            final byte[] ct = Base64.decode(ctB64, Base64.NO_WRAP);
            final byte[] iv = Base64.decode(ivB64, Base64.NO_WRAP);

            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            final SecretKey key = (SecretKey) ks.getKey(KEY_ALIAS, null);
            if (key == null) {
                listener.onError(-2, "指纹密钥已失效");
                return;
            }

            final Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));

            BiometricPrompt prompt = new BiometricPrompt(activity, mainExecutor,
                    new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    try {
                        Cipher c = result.getCryptoObject().getCipher();
                        byte[] pt = c.doFinal(ct);
                        listener.onUnlockSuccess(new String(pt, StandardCharsets.UTF_8));
                    } catch (Exception e) {
                        listener.onError(-1, e.getClass().getSimpleName());
                    }
                }

                @Override
                public void onAuthenticationError(int errorCode, CharSequence errString) {
                    if (errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                            || errorCode == BiometricPrompt.ERROR_USER_CANCELED
                            || errorCode == BiometricPrompt.ERROR_CANCELED) {
                        listener.onCancelled();
                    } else {
                        listener.onError(-1, String.valueOf(errString));
                    }
                }
            });

            BiometricPrompt.PromptInfo info = buildPromptInfo("解锁密钥库", "验证指纹以解锁你的密钥");
            prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
        } catch (KeyPermanentlyInvalidatedException e) {
            clear();
            listener.onError(-2, "指纹已变更，请重新登录后开启");
        } catch (Exception e) {
            listener.onError(-1, e.getClass().getSimpleName());
        }
    }

    /* =========================================================
       禁用 / 清除
       ========================================================= */

    public void disable() {
        clear();
    }

    private void clear() {
        prefs().edit().clear().apply();
        deleteKey();
    }

    /* =========================================================
       工具
       ========================================================= */

    private BiometricPrompt.PromptInfo buildPromptInfo(String title, String subtitle) {
        BiometricPrompt.PromptInfo.Builder b = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setNegativeButtonText("取消");
        // 允许设备凭据（锁屏密码）作为回退——API 30+ 才支持
        if (Build.VERSION.SDK_INT >= 30) {
            b.setAllowedAuthenticators(
                    BiometricManager.Authenticators.BIOMETRIC_STRONG
                            | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
        }
        return b.build();
    }
}
