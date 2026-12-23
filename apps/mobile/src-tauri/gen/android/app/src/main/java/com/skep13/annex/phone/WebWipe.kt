package com.skep13.annex.phone

interface WebData {
  val canDeleteEverything: Boolean
  fun deleteEverything(done: () -> Unit)
  fun deleteStorage()
  fun deleteCookies(done: () -> Unit)
  fun writeCookiesToDisk()
}

interface WebHistory {
  fun clearCache()
  fun clearHistory()
  fun clearFormData()
}

class WebWipe(private val data: WebData, private val history: () -> WebHistory?) {
  fun cookiesAndStorage(done: () -> Unit) {
    if (data.canDeleteEverything) {
      data.deleteEverything(done)
      return
    }
    data.deleteStorage()
    data.deleteCookies {
      data.writeCookiesToDisk()
      done()
    }
  }

  fun cache() {
    val shown = checkNotNull(history()) { "there is no web view to clear" }
    shown.clearCache()
    shown.clearHistory()
    shown.clearFormData()
  }

  fun wayBack() = checkNotNull(history()) { "there is no web view to clear" }.clearHistory()
}
