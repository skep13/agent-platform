package com.skep13.annex.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

private class Record(override val canDeleteEverything: Boolean) : WebData, WebHistory {
  val calls = mutableListOf<String>()
  var finish: () -> Unit = {}

  override fun deleteEverything(done: () -> Unit) {
    calls += "everything"
    finish = done
  }

  override fun deleteStorage() {
    calls += "storage"
  }

  override fun deleteCookies(done: () -> Unit) {
    calls += "cookies"
    finish = done
  }

  override fun writeCookiesToDisk() {
    calls += "cookies on disk"
  }

  override fun clearCache() {
    calls += "cache"
  }

  override fun clearHistory() {
    calls += "history"
  }

  override fun clearFormData() {
    calls += "form data"
  }
}

class WebWipeTest {
  private fun wipeOf(record: Record) = WebWipe(record) { record }

  @Test
  fun deletesEverythingAtOnceAndWaitsForTheAnswer() {
    val record = Record(canDeleteEverything = true)
    wipeOf(record).cookiesAndStorage { record.calls += "done" }
    assertEquals(listOf("everything"), record.calls)
    record.finish()
    assertEquals(listOf("everything", "done"), record.calls)
  }

  @Test
  fun deletesStorageAndCookiesOnAnOlderWebView() {
    val record = Record(canDeleteEverything = false)
    wipeOf(record).cookiesAndStorage { record.calls += "done" }
    assertEquals(listOf("storage", "cookies"), record.calls)
    record.finish()
    assertEquals(listOf("storage", "cookies", "cookies on disk", "done"), record.calls)
  }

  @Test
  fun clearsTheCacheAndTheWayBack() {
    val record = Record(canDeleteEverything = true)
    wipeOf(record).cache()
    assertEquals(listOf("cache", "history", "form data"), record.calls)
    record.calls.clear()
    wipeOf(record).wayBack()
    assertEquals(listOf("history"), record.calls)
  }

  @Test
  fun withoutAWebViewTheCacheIsAFailureAndNotDone() {
    val wipe = WebWipe(Record(canDeleteEverything = true)) { null }
    assertThrows(IllegalStateException::class.java) { wipe.cache() }
    assertThrows(IllegalStateException::class.java) { wipe.wayBack() }
  }
}
