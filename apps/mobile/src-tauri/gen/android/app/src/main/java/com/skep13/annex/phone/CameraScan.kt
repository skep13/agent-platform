package com.skep13.annex.phone

import android.graphics.Color
import android.util.Size
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

private val PICTURE_SIZE = Size(1280, 720)
private val PAGE_BACKGROUND = Color.rgb(9, 9, 10)

class CameraScan(
  private val activity: AppCompatActivity,
  private val webView: WebView,
  private val onText: (String) -> Unit,
  private val onFailure: (Exception) -> Unit,
) {
  private val reader = QrReader()
  private val readingThread: ExecutorService = Executors.newSingleThreadExecutor()
  private val picture = PreviewView(activity)
  private var cameras: ProcessCameraProvider? = null
  private var isOver = false

  fun start() {
    (webView.parent as ViewGroup).addView(picture, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    webView.bringToFront()
    webView.setBackgroundColor(Color.TRANSPARENT)
    val coming = ProcessCameraProvider.getInstance(activity)
    coming.addListener({ if (!isOver) orFail { show(coming.get()) } }, ContextCompat.getMainExecutor(activity))
  }

  fun stop() {
    if (isOver) return
    isOver = true
    cameras?.unbindAll()
    readingThread.shutdown()
    (picture.parent as? ViewGroup)?.removeView(picture)
    webView.setBackgroundColor(PAGE_BACKGROUND)
  }

  private fun show(provider: ProcessCameraProvider) {
    cameras = provider
    val preview = Preview.Builder().build().apply { surfaceProvider = picture.surfaceProvider }
    provider.bindToLifecycle(activity, CameraSelector.DEFAULT_BACK_CAMERA, preview, reading())
  }

  private fun reading(): ImageAnalysis {
    val size = ResolutionStrategy(PICTURE_SIZE, ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)
    return ImageAnalysis.Builder()
      .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
      .setResolutionSelector(ResolutionSelector.Builder().setResolutionStrategy(size).build())
      .build()
      .apply { setAnalyzer(readingThread, ::readOne) }
  }

  private fun readOne(image: ImageProxy) {
    val text = image.use { reader.read(it.greyPicture()) } ?: return
    activity.runOnUiThread { if (!isOver) onText(text) }
  }

  private fun orFail(work: () -> Unit) {
    try {
      work()
    } catch (error: Exception) {
      onFailure(error)
    }
  }
}

private fun ImageProxy.greyPicture(): GreyPicture {
  val brightness = planes[0]
  val light = ByteArray(brightness.buffer.remaining()).also(brightness.buffer::get)
  return GreyPicture(light, brightness.rowStride, width, height)
}
