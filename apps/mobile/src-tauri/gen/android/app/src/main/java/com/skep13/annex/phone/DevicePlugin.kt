package com.skep13.annex.phone

import android.app.Activity
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEY_STORE = "AndroidKeyStore"
private const val KEY_NAME = "paired-core"
private const val FILE_NAME = "paired-core.bin"
private const val CIPHER = "AES/GCM/NoPadding"
private const val KEY_BITS = 256
private const val TAG_BITS = 128
private const val IV_BYTES = 12

@InvokeArg
class WriteArgs {
  lateinit var secret: String
}

@TauriPlugin
class DevicePlugin(private val activity: Activity) : Plugin(activity) {
  private var webView: WebView? = null
  private val file get() = File(activity.noBackupFilesDir, FILE_NAME)
  private val keys: KeyStore by lazy { KeyStore.getInstance(KEY_STORE).apply { load(null) } }

  override fun load(webView: WebView) {
    this.webView = webView
  }

  @Command
  fun read(invoke: Invoke) = answer(invoke) {
    JSObject().apply { if (file.exists()) put("secret", decrypted(file.readBytes())) }
  }

  @Command
  fun write(invoke: Invoke) = answer(invoke) {
    val secret = invoke.parseArgs(WriteArgs::class.java).secret
    file.writeBytes(encrypted(secret))
    JSObject()
  }

  @Command
  fun clear(invoke: Invoke) = answer(invoke) {
    val isGone = !file.exists() || file.delete()
    keys.deleteEntry(KEY_NAME)
    check(isGone) { "the file could not be deleted" }
    JSObject()
  }

  @Command
  fun wipeWebData(invoke: Invoke) {
    val done = { invoke.resolve(JSObject()) }
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
      WebStorageCompat.deleteBrowsingData(WebStorage.getInstance()) { done() }
      return
    }
    WebStorage.getInstance().deleteAllData()
    CookieManager.getInstance().removeAllCookies {
      CookieManager.getInstance().flush()
      done()
    }
  }

  @Command
  fun forgetWayBack(invoke: Invoke) {
    webView?.clearHistory()
    invoke.resolve(JSObject())
  }

  private fun answer(invoke: Invoke, work: () -> JSObject) {
    try {
      invoke.resolve(work())
    } catch (error: Exception) {
      invoke.reject(error.message ?: error.javaClass.simpleName)
    }
  }

  private fun key(): SecretKey = keys.getKey(KEY_NAME, null) as SecretKey? ?: newKey()

  private fun newKey(): SecretKey {
    val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    val rules = KeyGenParameterSpec.Builder(KEY_NAME, purposes)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(KEY_BITS)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEY_STORE).apply { init(rules) }.generateKey()
  }

  private fun encrypted(secret: String): ByteArray {
    val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
    return cipher.iv + cipher.doFinal(secret.toByteArray())
  }

  private fun decrypted(kept: ByteArray): String {
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, kept, 0, IV_BYTES))
    return String(cipher.doFinal(kept, IV_BYTES, kept.size - IV_BYTES))
  }
}
