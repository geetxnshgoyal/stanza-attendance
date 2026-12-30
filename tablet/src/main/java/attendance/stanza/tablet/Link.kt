package attendance.stanza.tablet

import android.util.Log
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI

/**
 * Tells the website who was marked and learns who lives in this hostel. The secret from the pairing code shows that it is
 * our tablet, and HTTPS keeps everything private. The other end is tablet.js.
 */
class Link(private val store: Store, private val about: () -> JSONObject, private val onChange: () -> Unit) : Thread("link") {
    class Code(val site: String, val bearer: String)

    private val bell = Object(); private var rung = false
    @Volatile private var running = true
    /** Asks for a talk with the website right now. */
    fun ring() = synchronized(bell) { rung = true; bell.notifyAll() }
    fun finish() { running = false; interrupt() }
    /** One more talk before this tablet leaves. It waits for the answer. */
    fun last() { try { val code = store["code"]?.let(::parse) ?: return; while (talk(code)) Unit } catch (e: Exception) { Log.i("Stanza", "left without telling: ${e.message}") } }

    override fun run() {
        while (running) try {
            var more = true; var failed = false
            while (more) more = try { val code = store["code"]?.let(::parse); code != null && talk(code) } catch (e: IOException) { Log.i("Stanza", "website not reached: ${e.message}"); failed = true; false } catch (e: JSONException) { Log.w("Stanza", "answer not understood", e); failed = true; false }
            // Often while attendance runs. Otherwise rarely, so that the database can sleep.
            val pause = if (store["host"] == null || store.near()) 15_000L else if (failed) 120_000L else minOf(1_800_000L, store.untilNear())
            synchronized(bell) { if (!rung) bell.wait(pause); rung = false }
        } catch (e: InterruptedException) { return }
    }

    /** One round. True if there is more to tell. */
    private fun talk(code: Code): Boolean {
        val told = store.waiting()
        val answer = exchange(code, JSONObject().put("list", store["list"] ?: "").put("told", JSONArray(told.map { it.second })).put("about", about()))
        if (answer.optBoolean("removed")) { store.forget(); onChange(); return false }
        store.take(answer, told.map { it.first }); store["host"] = code.site
        onChange()
        return told.size >= 100
    }

    private fun exchange(code: Code, ask: JSONObject): JSONObject {
        val c = URI("${code.site}/api/tablet").toURL().openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"; c.connectTimeout = 10_000; c.readTimeout = 30_000; c.doOutput = true; c.instanceFollowRedirects = false
            c.setRequestProperty("Content-Type", "application/json"); c.setRequestProperty("Authorization", "Bearer ${code.bearer}")
            c.outputStream.use { it.write(ask.toString().toByteArray()) }
            val status = c.responseCode; val text = (if (status == 200) c.inputStream else c.errorStream)?.use { it.readBytes().decodeToString() }.orEmpty()
            if (status == 200) return JSONObject(text)
            // The website itself, and not something in between, says that it does not know this tablet any more.
            if (status == 401 && runCatching { JSONObject(text).has("error") }.getOrDefault(false)) return JSONObject().put("removed", true)
            throw IOException("status $status")
        } finally { c.disconnect() }
    }

    companion object {
        /** The pairing code: stanza2 <address of the website> <secret>. Null for any other text. */
        fun parse(text: String): Code? { val p = text.trim().split(' '); return if (p.size == 3 && p[0] == "stanza2" && Regex("https?://[A-Za-z0-9.:-]+").matches(p[1]) && Regex("[0-9a-f]{16}\\.[\\w-]{32}").matches(p[2])) Code(p[1], p[2]) else null }
    }
}
