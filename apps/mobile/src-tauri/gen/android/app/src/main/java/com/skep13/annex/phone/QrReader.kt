package com.skep13.annex.phone

import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

class GreyPicture(val light: ByteArray, val bytesPerRow: Int, val width: Int, val height: Int)

class QrReader {
  private val reader = QRCodeReader()
  private val hints = mapOf(DecodeHintType.TRY_HARDER to true)

  fun read(picture: GreyPicture): String? {
    val source = PlanarYUVLuminanceSource(picture.light, picture.bytesPerRow, picture.height, 0, 0, picture.width, picture.height, false)
    return try {
      reader.decode(BinaryBitmap(HybridBinarizer(source)), hints).text
    } catch (_: ReaderException) {
      null
    }
  }
}
