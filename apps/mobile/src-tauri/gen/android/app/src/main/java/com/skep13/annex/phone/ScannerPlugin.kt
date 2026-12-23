package com.skep13.annex.phone

import android.Manifest
import android.app.Activity
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

private const val CAMERA = "camera"

@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.CAMERA], alias = CAMERA)])
class ScannerPlugin(private val activity: Activity) : Plugin(activity) {
  private var webView: WebView? = null
  private var asked: Invoke? = null
  private var running: CameraScan? = null

  override fun load(webView: WebView) {
    this.webView = webView
  }

  @Command
  @PermissionCallback
  override fun checkPermissions(invoke: Invoke) = super.checkPermissions(invoke)

  @Command
  override fun requestPermissions(invoke: Invoke) = super.requestPermissions(invoke)

  @Command
  fun scan(invoke: Invoke) = activity.runOnUiThread {
    finish { it.reject("another scan was started") }
    val shown = webView
    if (getPermissionState(CAMERA) != PermissionState.GRANTED || shown == null) {
      invoke.reject("the camera may not be used")
      return@runOnUiThread
    }
    asked = invoke
    running = CameraScan(
      activity as AppCompatActivity,
      shown,
      onText = { text -> finish { it.resolve(JSObject().apply { put("content", text) }) } },
      onFailure = { error -> finish { it.reject(error.message ?: error.javaClass.simpleName) } },
    ).also(CameraScan::start)
  }

  @Command
  fun cancel(invoke: Invoke) = activity.runOnUiThread {
    finish { it.reject("cancelled") }
    invoke.resolve()
  }

  override fun onDestroy(activity: AppCompatActivity) = finish { it.reject("the app was closed") }

  private fun finish(answer: (Invoke) -> Unit) {
    running?.stop()
    running = null
    asked?.let(answer)
    asked = null
  }
}
