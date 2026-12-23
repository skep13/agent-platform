package com.skep13.annex.phone

import java.util.Random
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val WIDTH = 1280
private const val HEIGHT = 720
private const val QUIET_ZONE = 4
private const val ROOM = 90
private const val PAPER = 215
private const val INK = 45
private const val NOISE = 8.0
private const val SAMPLES = 3

private class PairingCode(val text: String, val rows: List<String>) {
  fun brightnessAt(column: Int, row: Int): Int {
    val size = rows.size
    if (column !in -QUIET_ZONE until size + QUIET_ZONE || row !in -QUIET_ZONE until size + QUIET_ZONE) return ROOM
    return if (rows.getOrNull(row)?.getOrNull(column) == '1') INK else PAPER
  }
}

class QrReaderTest {
  private val codes = checkNotNull(javaClass.getResource("/pairing-codes.txt")).readText().trim().split("\n\n").map { block ->
    block.lines().let { PairingCode(it.first(), it.drop(1)) }
  }

  private fun pictureOf(code: PairingCode, pixelsPerModule: Double, degrees: Double = 0.0, extraBytesPerRow: Int = 0): GreyPicture {
    val random = Random(7)
    val bytesPerRow = WIDTH + extraBytesPerRow
    val light = ByteArray(bytesPerRow * (HEIGHT - 1) + WIDTH)
    val (turnX, turnY) = Math.toRadians(degrees).let { cos(it) to sin(it) }
    for (y in 0 until HEIGHT) for (x in 0 until WIDTH) {
      var sum = 0
      for (step in 0 until SAMPLES * SAMPLES) {
        val dx = x + (step % SAMPLES + 0.5) / SAMPLES - WIDTH / 2.0
        val dy = y + (step / SAMPLES + 0.5) / SAMPLES - HEIGHT / 2.0
        val column = (dx * turnX + dy * turnY) / pixelsPerModule + code.rows.size / 2.0
        val row = (dy * turnX - dx * turnY) / pixelsPerModule + code.rows.size / 2.0
        sum += code.brightnessAt(floor(column).toInt(), floor(row).toInt())
      }
      val seen = sum / (SAMPLES * SAMPLES) + random.nextGaussian() * NOISE
      light[y * bytesPerRow + x] = seen.toInt().coerceIn(0, 255).toByte()
    }
    return GreyPicture(light, bytesPerRow, WIDTH, HEIGHT)
  }

  private fun assertReads(what: String, picture: (PairingCode) -> GreyPicture) {
    assertTrue(codes.size >= 2)
    for (code in codes) assertEquals("$what: ${code.text}", code.text, QrReader().read(picture(code)))
  }

  @Test
  fun readsThePairingCodeAtNormalSize() = assertReads("normal") { pictureOf(it, pixelsPerModule = 9.0) }

  @Test
  fun readsThePairingCodeWhenItIsSmall() = assertReads("small") { pictureOf(it, pixelsPerModule = 3.0) }

  @Test
  fun readsThePairingCodeWhenThePhoneIsHeldAtAnAngle() {
    for (degrees in listOf(12.0, 90.0, 200.0)) assertReads("$degrees degrees") { pictureOf(it, pixelsPerModule = 6.0, degrees = degrees) }
  }

  @Test
  fun readsAPictureWhoseRowsArePadded() = assertReads("padded") { pictureOf(it, pixelsPerModule = 6.0, extraBytesPerRow = 64) }

  @Test
  fun readsNothingInARoomWithoutACode() {
    assertNull(QrReader().read(pictureOf(PairingCode("", emptyList()), pixelsPerModule = 6.0)))
  }
}
