package app.lite.restnotification

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * One side's rest on the lock screen, what its buttons did that JS hasn't saved yet, and how it alerts. On
 * disk, so they outlive the process. Writes wait for the disk, because Android can end the process right after.
 */
internal class RestStore(context: Context, side: Side) {
  private val restKey = "rest" + side.keySuffix
  private val changeKey = "change" + side.keySuffix
  private val prefs = context.getSharedPreferences("rest_timer", Context.MODE_PRIVATE)

  var state: RestState
    get() = RestState(parse(prefs.getString(restKey, null), ::restOf), parseChange(changeJson))
    set(value) {
      prefs.edit()
        .putString(restKey, value.rest?.let(::json))
        .putString(changeKey, value.change?.let(::json))
        .commit()
    }

  /** The same for every side. */
  var alerts: AlertSettings
    get() = AlertSettings().let {
      AlertSettings(
        prefs.getBoolean("sound", it.sound),
        prefs.getBoolean("vibration", it.vibration),
        prefs.getBoolean("longVibration", it.longVibration),
        prefs.getBoolean("keepRinging", it.keepRinging)
      )
    }
    set(value) {
      prefs.edit()
        .putBoolean("sound", value.sound)
        .putBoolean("vibration", value.vibration)
        .putBoolean("longVibration", value.longVibration)
        .putBoolean("keepRinging", value.keepRinging)
        .commit()
    }

  /** The change as JS gets it and hands it back in `acknowledge`. "" for none. */
  val changeJson: String get() = prefs.getString(changeKey, null).orEmpty()

  fun parseChange(json: String): RestChange? = parse(json) {
    val ends = it.getJSONArray("knownEnds")
    RestChange(
      it.getLong("startedAt"),
      List(ends.length(), ends::getLong),
      if (it.isNull("endsAt")) null else it.getLong("endsAt")
    )
  }

  private fun restOf(json: JSONObject): Rest {
    val t = json.getJSONArray("times")
    return Rest(
      t.getLong(0), t.getLong(1), t.getLong(2), t.getLong(3),
      json.getBoolean("countUp"), json.getString("label"),
      // A rest from before there were sides has none.
      json.optBoolean("upNext", true)
    )
  }

  private fun json(rest: Rest) = JSONObject()
    .put("times", JSONArray(listOf(rest.startedAt, rest.endsAt, rest.overAt, rest.goneAt)))
    .put("countUp", rest.countUp)
    .put("label", rest.label)
    .put("upNext", rest.upNext)
    .toString()

  private fun json(change: RestChange) = JSONObject()
    .put("startedAt", change.startedAt)
    .put("knownEnds", JSONArray(change.knownEnds))
    .put("endsAt", change.endsAt ?: JSONObject.NULL)
    .toString()

  private fun <T> parse(json: String?, read: (JSONObject) -> T): T? =
    json?.let { runCatching { read(JSONObject(it)) }.getOrNull() }
}
