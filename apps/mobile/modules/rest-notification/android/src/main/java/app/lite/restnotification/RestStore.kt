package app.lite.restnotification

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * The rest on the lock screen, and what its buttons did that JS hasn't saved yet. On disk, so both
 * outlive the process. Writes wait for the disk, because Android can end the process right after.
 */
internal class RestStore(context: Context) {
  private val prefs = context.getSharedPreferences("rest_timer", Context.MODE_PRIVATE)

  val rest: Rest?
    get() = read("rest") {
      val t = it.getJSONArray("times")
      Rest(
        t.getLong(0), t.getLong(1), t.getLong(2), t.getLong(3),
        it.getBoolean("countUp"), it.getString("label")
      )
    }

  val change: RestChange?
    get() = read("change") {
      RestChange(
        it.getLong("startedAt"),
        it.getJSONArray("knownEnds").let { ends -> List(ends.length(), ends::getLong) },
        if (it.isNull("endsAt")) null else it.getLong("endsAt")
      )
    }

  /** The change as JS gets it and hands it back in `acknowledge`. "" for none. */
  val changeJson: String get() = prefs.getString("change", null).orEmpty()

  fun save(rest: Rest?, change: RestChange?) {
    prefs.edit()
      .putString("rest", rest?.let {
        JSONObject()
          .put("times", JSONArray(listOf(it.startedAt, it.endsAt, it.overAt, it.goneAt)))
          .put("countUp", it.countUp)
          .put("label", it.label)
          .toString()
      })
      .putString("change", change?.let {
        JSONObject()
          .put("startedAt", it.startedAt)
          .put("knownEnds", JSONArray(it.knownEnds))
          .put("endsAt", it.endsAt ?: JSONObject.NULL)
          .toString()
      })
      .commit()
  }

  private fun <T> read(key: String, parse: (JSONObject) -> T): T? =
    prefs.getString(key, null)?.let { runCatching { parse(JSONObject(it)) }.getOrNull() }
}
