package attendance.stanza.tablet

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * What the tablet has to know by itself, so that it also works while the computer is off: the students' names and face
 * numbers, who is marked today, and what the computer has not been told yet.
 */
class Store(context: Context, private val clock: () -> Long = System::currentTimeMillis) : SQLiteOpenHelper(context, "stanza.db", null, 1) {
    class Student(val id: Long, val name: String, val face: FloatArray)
    class Hit(val id: Long, val name: String, val distance: Double)
    class Rules(val level: String, val matching: String)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execSQL("CREATE TABLE student (id INTEGER PRIMARY KEY, name TEXT NOT NULL, face BLOB NOT NULL)")
        // One row per student per day, like the register on the computer. A second scan on the same day changes nothing.
        db.execSQL("CREATE TABLE marked (day TEXT NOT NULL, student INTEGER NOT NULL, PRIMARY KEY (day, student))")
        db.execSQL("CREATE TABLE waiting (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)")
    }
    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) = Unit

    operator fun get(key: String): String? = readableDatabase.rawQuery("SELECT value FROM setting WHERE key = ?", arrayOf(key)).use { if (it.moveToFirst()) it.getString(0) else null }
    operator fun set(key: String, value: String?) { if (value == null) writableDatabase.execSQL("DELETE FROM setting WHERE key = ?", arrayOf(key)) else writableDatabase.execSQL("INSERT OR REPLACE INTO setting VALUES (?, ?)", arrayOf(key, value)) }

    /** The computer's time. Its clock counts, not the tablet's, so both agree on what day it is. */
    fun now(): Instant = Instant.ofEpochMilli(maxOf(clock() + (this["ahead"]?.toLong() ?: 0), this["latest"]?.toLong() ?: 0)) // never earlier than the last contact, should the tablet's clock be reset
    fun zone(): ZoneId = runCatching { ZoneId.of(this["zone"]) }.getOrDefault(ZoneId.systemDefault())
    fun day(at: Instant = now()): String = DateTimeFormatter.ISO_LOCAL_DATE.format(at.atZone(zone()))

    fun rules() = Rules(this["level"] ?: "normal", this["matching"] ?: "normal")
    @Volatile private var known: List<Student>? = null
    fun students(): List<Student> = known ?: readableDatabase.rawQuery("SELECT id, name, face FROM student", null).use { c -> buildList { while (c.moveToNext()) add(Student(c.getLong(0), c.getString(1), numbers(c.getBlob(2)))) } }.also { known = it }

    /** The student this is, or null when nobody is close enough or two are too alike to call. The same limits as in db.js. */
    fun match(face: FloatArray, rules: Rules): Hit? {
        val limit = when (rules.matching) { "strict" -> 1.0; "relaxed" -> 1.11; else -> 1.07 }
        val near = students().map { it to Vision.distance(it.face, face) }.sortedBy { it.second }
        val (student, distance) = near.firstOrNull() ?: return null
        return if (distance > limit || (near.size > 1 && (near[1].second - distance) / limit < 0.06)) null else Hit(student.id, student.name, distance)
    }

    /** The first scan of the day marks attendance. True if this was it. */
    fun mark(student: Long, distance: Double, readings: Real.Readings): Boolean = together { db ->
        val at = now()
        db.compileStatement("INSERT OR IGNORE INTO marked VALUES (?, ?)").use { it.bindString(1, day(at)); it.bindLong(2, student); it.executeUpdateDelete() > 0 }.also { first ->
            if (first) tell(db, JSONObject().put("student", student).put("at", at.toEpochMilli()).put("distance", distance).put("readings", json(readings)))
        }
    }
    fun refused(student: Long?, reason: String, readings: Real.Readings) = tell(writableDatabase, JSONObject().put("refused", reason).put("student", student ?: JSONObject.NULL).put("at", now().toEpochMilli()).put("readings", json(readings)))
    private fun tell(db: SQLiteDatabase, body: JSONObject) = db.execSQL("INSERT INTO waiting (body) VALUES (?)", arrayOf(body.toString()))
    private fun json(r: Real.Readings) = JSONObject().put("n", r.n).put("real", r.real).put("paper", r.paper).put("screen", r.screen).put("device", r.device ?: JSONObject.NULL).put("move", r.move).put("seconds", r.seconds).put("lids", r.lids).put("turn", r.turn).put("size", r.size)

    /** What the computer has not been told yet, oldest first. */
    fun waiting(most: Int = 100): List<Pair<Long, JSONObject>> = readableDatabase.rawQuery("SELECT id, body FROM waiting ORDER BY id LIMIT $most", null).use { c -> buildList { while (c.moveToNext()) add(c.getLong(0) to JSONObject(c.getString(1))) } }
    fun waitingCount(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM waiting", null).use { it.moveToFirst(); it.getInt(0) }

    /** Takes over the computer's answer. told are the messages it has now received. */
    fun take(answer: JSONObject, told: List<Long>) = together { db ->
        for (id in told) db.execSQL("DELETE FROM waiting WHERE id = ?", arrayOf(id))
        this["ahead"] = (answer.getLong("now") - clock()).toString(); this["latest"] = answer.getLong("now").toString()
        for (key in arrayOf("zone", "level", "matching", "password")) if (answer.has(key)) this[key] = if (answer.isNull(key)) null else answer.getString(key)
        answer.optJSONArray("students")?.let { list ->
            db.execSQL("DELETE FROM student")
            for (s in list.objects()) db.execSQL("INSERT INTO student VALUES (?, ?, ?)", arrayOf<Any>(s.getLong("id"), s.getString("name"), android.util.Base64.decode(s.getString("face"), 0)))
            this["list"] = answer.getString("list"); known = null
        }
        // The computer's register counts: it also has marks made there and corrections by the admin. Marks it does not know yet stay.
        val day = answer.getString("day")
        db.execSQL("DELETE FROM marked"); val marked = answer.getJSONArray("marked")
        for (i in 0 until marked.length()) db.execSQL("INSERT OR IGNORE INTO marked VALUES (?, ?)", arrayOf<Any>(day, marked.getLong(i)))
        for ((_, m) in waiting(Int.MAX_VALUE)) if (!m.has("refused")) db.execSQL("INSERT OR IGNORE INTO marked VALUES (?, ?)", arrayOf<Any>(day(Instant.ofEpochMilli(m.getLong("at"))), m.getLong("student")))
    }
    /** Forgets everything of the computer it was connected to. */
    fun forget() = together { db -> for (t in arrayOf("student", "marked", "waiting", "setting")) db.execSQL("DELETE FROM $t"); known = null }

    private fun <T> together(work: (SQLiteDatabase) -> T): T { val db = writableDatabase; db.beginTransaction(); try { return work(db).also { db.setTransactionSuccessful() } } finally { db.endTransaction() } }

    companion object {
        fun numbers(bytes: ByteArray): FloatArray { val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer(); return FloatArray(b.remaining()).also(b::get) }
        fun JSONArray.objects() = (0 until length()).map(::getJSONObject)
    }
}
