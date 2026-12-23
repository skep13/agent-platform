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
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

private const val KEY_STORE = "AndroidKeyStore"
private const val KEY_NAME = "paired-core"
private const val FILE_NAME = "paired-core.bin"
private const val KEY_BITS = 256

@InvokeArg
class WriteArgs {
  lateinit var secret: String
}

@TauriPlugin
class DevicePlugin(private val activity: Activity) : Plugin(activity) {
  private var webView: WebView? = null
  private val entry by lazy { KeptEntry(File(activity.noBackupFilesDir, FILE_NAME), KeyInTheKeyStore()) }
  private val wipe = WebWipe(DataOfEveryPage()) { webView?.let(::HistoryOf) }

  override fun load(webView: WebView) {
    this.webView = webView
  }

  @Command
  fun read(invoke: Invoke) = answer(invoke) {
    JSObject().apply { entry.read()?.let { put("secret", it) } }
  }

  @Command
  fun write(invoke: Invoke) = answer(invoke) {
    entry.write(invoke.parseArgs(WriteArgs::class.java).secret)
    JSObject()
  }

  @Command
  fun clear(invoke: Invoke) = answer(invoke) {
    entry.clear()
    JSObject()
  }

  @Command
  fun wipeWebData(invoke: Invoke) = orReject(invoke) {
    wipe.cookiesAndStorage { invoke.resolve(JSObject()) }
  }

  @Command
  fun wipeCache(invoke: Invoke) = answer(invoke) {
    wipe.cache()
    JSObject()
  }

  @Command
  fun forgetWayBack(invoke: Invoke) = answer(invoke) {
    wipe.wayBack()
    JSObject()
  }

  private fun answer(invoke: Invoke, work: () -> JSObject) = orReject(invoke) { invoke.resolve(work()) }

  private fun orReject(invoke: Invoke, work: () -> Unit) {
    try {
      work()
    } catch (error: Exception) {
      invoke.reject(error.message ?: error.javaClass.simpleName)
    }
  }
}

private class KeyInTheKeyStore : EntryKey {
  private val keys = KeyStore.getInstance(KEY_STORE).apply { load(null) }

  override fun held(): SecretKey = keys.getKey(KEY_NAME, null) as SecretKey? ?: newKey()

  override fun forget() = keys.deleteEntry(KEY_NAME)

  private fun newKey(): SecretKey {
    val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    val rules = KeyGenParameterSpec.Builder(KEY_NAME, purposes)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(KEY_BITS)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEY_STORE).apply { init(rules) }.generateKey()
  }
}

private class DataOfEveryPage : WebData {
  override val canDeleteEverything get() = WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)

  override fun deleteEverything(done: () -> Unit) = WebStorageCompat.deleteBrowsingData(WebStorage.getInstance()) { done() }

  override fun deleteStorage() = WebStorage.getInstance().deleteAllData()

  override fun deleteCookies(done: () -> Unit) = CookieManager.getInstance().removeAllCookies { done() }

  override fun writeCookiesToDisk() = CookieManager.getInstance().flush()
}

private class HistoryOf(private val webView: WebView) : WebHistory {
  override fun clearCache() = webView.clearCache(true)

  override fun clearHistory() = webView.clearHistory()

  override fun clearFormData() = webView.clearFormData()
}
