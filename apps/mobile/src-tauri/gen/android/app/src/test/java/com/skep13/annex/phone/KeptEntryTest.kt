package com.skep13.annex.phone

import java.io.File
import java.security.GeneralSecurityException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SECRET = "the token of the phone"

private class KeyInMemory : EntryKey {
  var key: SecretKey? = null
  override fun held(): SecretKey = key ?: KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { key = it }
  override fun forget() {
    key = null
  }
}

class KeptEntryTest {
  @get:Rule
  val folder = TemporaryFolder()
  private val key = KeyInMemory()
  private val file by lazy { File(folder.root, "entry.bin") }
  private val entry by lazy { KeptEntry(file, key) }

  @Test
  fun keepsTheSecretUnreadableInTheFile() {
    assertNull(entry.read())
    entry.write(SECRET)
    assertEquals(SECRET, entry.read())
    assertFalse(String(file.readBytes(), Charsets.ISO_8859_1).contains(SECRET))
  }

  @Test
  fun clearingRemovesTheFileAndTheKey() {
    entry.write(SECRET)
    entry.clear()
    assertFalse(file.exists())
    assertNull(key.key)
    assertNull(entry.read())
    entry.clear()
  }

  @Test
  fun clearingForgetsTheKeyAndSaysSoWhenTheFileStays() {
    assertTrue(file.mkdir() && File(file, "in the way").createNewFile())
    key.held()
    assertThrows(IllegalStateException::class.java) { entry.clear() }
    assertNull(key.key)
  }

  @Test
  fun anEntryWhoseKeyIsGoneIsAnErrorAndNotNothing() {
    entry.write(SECRET)
    key.forget()
    assertThrows(GeneralSecurityException::class.java) { entry.read() }
  }
}
