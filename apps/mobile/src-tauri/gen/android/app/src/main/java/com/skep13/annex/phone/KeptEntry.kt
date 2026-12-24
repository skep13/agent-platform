package com.skep13.annex.phone

import java.io.File
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val CIPHER = "AES/GCM/NoPadding"
private const val TAG_BITS = 128
private const val IV_BYTES = 12

interface EntryKey {
  fun held(): SecretKey
  fun forget()
}

class KeptEntry(private val file: File, private val key: EntryKey) {
  fun read(): String? = if (file.exists()) decrypted(file.readBytes()) else null

  fun write(secret: String) = file.writeBytes(encrypted(secret))

  fun clear() {
    val isGone = !file.exists() || file.delete()
    key.forget()
    check(isGone) { "the file could not be deleted" }
  }

  private fun encrypted(secret: String): ByteArray {
    val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key.held()) }
    return cipher.iv + cipher.doFinal(secret.toByteArray())
  }

  private fun decrypted(kept: ByteArray): String {
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, key.held(), GCMParameterSpec(TAG_BITS, kept, 0, IV_BYTES))
    return String(cipher.doFinal(kept, IV_BYTES, kept.size - IV_BYTES))
  }
}
