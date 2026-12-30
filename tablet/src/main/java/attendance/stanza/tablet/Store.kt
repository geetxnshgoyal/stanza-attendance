package attendance.stanza.tablet

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * What the tablet has to know by itself, so that it also works without internet: the names, rooms and face
 * numbers of its hostel, who is marked today, and what the website has not been told yet.
 */
class Store(context: Context, private val clock: () -> Long = System::currentTimeMillis) : SQLiteOpenHelper(context, "stanza.db", null, 2) {
    /** face is empty for a student whose face has not been added yet. */
    class Student(val id: Long, val name: String, val room: String, val face: FloatArray)
    class Hit(val student: Student, val distance: Double)
    class Rules(val level: String, val matching: String)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execSQL("CREATE TABLE student (id INTEGER PRIMARY KEY, name TEXT NOT NULL, room TEXT NOT NULL, face BLOB NOT NULL)")
        // One row per student per day, like the register on the website. A second scan on the same day changes nothing.
        db.execSQL("CREATE TABLE marked (day TEXT NOT NULL, student INTEGER NOT NULL, time TEXT NOT NULL, PRIMARY KEY (day, student))")
        db.execSQL("CREATE TABLE waiting (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)")
    }
    /** Version 1 talked to a computer in the same room. It has to be connected anew. */
    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) { for (t in arrayOf("student", "marked", "waiting", "setting")) db.execSQL("DROP TABLE IF EXISTS $t"); onCreate(db) }

    operator fun get(key: String): String? = readableDatabase.rawQuery("SELECT value FROM setting WHERE key = ?", arrayOf(key)).use { if (it.moveToFirst()) it.getString(0) else null }
    operator fun set(key: String, value: String?) { if (value == null) writableDatabase.execSQL("DELETE FROM setting WHERE key = ?", arrayOf(key)) else writableDatabase.execSQL("INSERT OR REPLACE INTO setting VALUES (?, ?)", arrayOf(key, value)) }

    /** The website's time. Its clock counts, not the tablet's, so both agree on what day it is. */
    fun now(): Instant = Instant.ofEpochMilli(maxOf(clock() + (this["ahead"]?.toLong() ?: 0), this["latest"]?.toLong() ?: 0)) // never earlier than the last contact, should the tablet's clock be reset
    fun zone(): ZoneId = runCatching { ZoneId.of(this["zone"]) }.getOrDefault(ZoneId.systemDefault())
    fun day(at: Instant = now()): String = DateTimeFormatter.ISO_LOCAL_DATE.format(at.atZone(zone()))

    // The hostel's hours. Nobody is marked outside of them.
    private fun hour(key: String) = runCatching { LocalTime.parse(this[key]) }.getOrNull()
    val opens get() = hour("opens"); val closes get() = hour("closes")
    private fun time() = now().atZone(zone()).toLocalTime()
    fun open(): Boolean { val from = opens ?: return false; val to = closes ?: return false; return time().let { it >= from && it < to } }
    /** Attendance runs, or is about to, or has just ended. */
    fun near(): Boolean { val from = opens ?: return true; val to = closes ?: return true; val t = time().toSecondOfDay(); return t >= from.toSecondOfDay() - 600 && t <= to.toSecondOfDay() + 600 }
    /** Milliseconds until the next near, at least one minute. */
    fun untilNear(): Long { val from = (opens ?: return 60_000).toSecondOfDay() - 600; return maxOf(60, Math.floorMod(from - time().toSecondOfDay(), 86_400)) * 1000L }

    fun rules() = Rules(this["level"] ?: "normal", this["matching"] ?: "normal")
    @Volatile private var known: List<Student>? = null
    fun students(): List<Student> = known ?: readableDatabase.rawQuery("SELECT id, name, room, face FROM student ORDER BY name COLLATE NOCASE", null).use { c -> buildList { while (c.moveToNext()) add(Student(c.getLong(0), c.getString(1), c.getString(2), numbers(c.getBlob(3)))) } }.also { known = it }

    /** The student this is, or null when nobody is close enough or two are too alike to call. */
    fun match(face: FloatArray, rules: Rules): Hit? {
        val limit = when (rules.matching) { "strict" -> 1.0; "relaxed" -> 1.11; else -> 1.07 }
        val near = students().filter { it.face.size == face.size }.map { it to Vision.distance(it.face, face) }.sortedBy { it.second }
        val (student, distance) = near.firstOrNull() ?: return null
        return if (distance > limit || (near.size > 1 && (near[1].second - distance) / limit < 0.06)) null else Hit(student, distance)
    }

    class Mark(val first: Boolean, val time: LocalTime)
    /** The first scan of the day marks attendance. Later ones only show its time. */
    fun mark(student: Long, readings: Real.Readings): Mark = together { db ->
        val at = now(); val time = clockOf(at)
        db.compileStatement("INSERT OR IGNORE INTO marked VALUES (?, ?, ?)").use { it.bindString(1, day(at)); it.bindLong(2, student); it.bindString(3, time); it.executeUpdateDelete() > 0 }.let { first ->
            if (first) tell(db, JSONObject().put("student", student).put("at", at.toEpochMilli()).put("readings", json(readings)))
            Mark(first, LocalTime.parse(times(day(at))[student] ?: time))
        }
    }
    private fun clockOf(at: Instant) = DateTimeFormatter.ofPattern("HH:mm:ss").format(at.atZone(zone()))
    private fun times(day: String): Map<Long, String> = readableDatabase.rawQuery("SELECT student, time FROM marked WHERE day = ?", arrayOf(day)).use { c -> buildMap { while (c.moveToNext()) put(c.getLong(0), c.getString(1)) } }
    /** Who is marked today, the latest first, and who is not. */
    fun lists(): Pair<List<Pair<Student, LocalTime>>, List<Student>> { val t = times(day()); val (yes, no) = students().partition { it.id in t }; return yes.map { it to LocalTime.parse(t.getValue(it.id)) }.sortedByDescending { it.second } to no }

    fun refused(student: Long?, reason: String, readings: Real.Readings) = tell(writableDatabase, JSONObject().put("refused", reason).put("student", student ?: JSONObject.NULL).put("at", now().toEpochMilli()).put("readings", json(readings)))
    private fun tell(db: SQLiteDatabase, body: JSONObject) = db.execSQL("INSERT INTO waiting (body) VALUES (?)", arrayOf(body.toString()))
    private fun json(r: Real.Readings) = JSONObject().put("n", r.n).put("real", r.real).put("paper", r.paper).put("screen", r.screen).put("device", r.device ?: JSONObject.NULL).put("move", r.move).put("seconds", r.seconds).put("lids", r.lids).put("turn", r.turn).put("size", r.size)

    /** What the website has not been told yet, oldest first. */
    fun waiting(most: Int = 100): List<Pair<Long, JSONObject>> = readableDatabase.rawQuery("SELECT id, body FROM waiting ORDER BY id LIMIT $most", null).use { c -> buildList { while (c.moveToNext()) add(c.getLong(0) to JSONObject(c.getString(1))) } }
    fun waitingCount(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM waiting", null).use { it.moveToFirst(); it.getInt(0) }

    /** Takes over the website's answer. told are the messages it has now received. */
    fun take(answer: JSONObject, told: List<Long>) = together { db ->
        for (id in told) db.execSQL("DELETE FROM waiting WHERE id = ?", arrayOf(id))
        this["ahead"] = (answer.getLong("now") - clock()).toString(); this["latest"] = answer.getLong("now").toString()
        for (key in arrayOf("zone", "level", "matching", "password", "company", "hostel", "opens", "closes")) if (answer.has(key)) this[key] = if (answer.isNull(key)) null else answer.getString(key)
        answer.optJSONArray("students")?.let { list ->
            db.execSQL("DELETE FROM student")
            for (s in list.objects()) db.execSQL("INSERT INTO student VALUES (?, ?, ?, ?)", arrayOf<Any>(s.getLong("id"), s.getString("name"), s.getString("room"), android.util.Base64.decode(s.getString("face"), 0)))
            this["list"] = answer.getString("list"); known = null
        }
        // The website's register counts: it also has corrections by the admin. Marks it does not know yet stay.
        val day = answer.getString("day")
        db.execSQL("DELETE FROM marked"); val marked = answer.getJSONArray("marked"); val times = answer.getJSONArray("times")
        for (i in 0 until marked.length()) db.execSQL("INSERT OR IGNORE INTO marked VALUES (?, ?, ?)", arrayOf<Any>(day, marked.getLong(i), times.getString(i)))
        for ((_, m) in waiting(Int.MAX_VALUE)) if (!m.has("refused")) { val at = Instant.ofEpochMilli(m.getLong("at")); db.execSQL("INSERT OR IGNORE INTO marked VALUES (?, ?, ?)", arrayOf<Any>(day(at), m.getLong("student"), clockOf(at))) }
    }
    /** Forgets everything of the website it was connected to. */
    fun forget() = together { db -> for (t in arrayOf("student", "marked", "waiting", "setting")) db.execSQL("DELETE FROM $t"); known = null }

    private fun <T> together(work: (SQLiteDatabase) -> T): T { val db = writableDatabase; db.beginTransaction(); try { return work(db).also { db.setTransactionSuccessful() } } finally { db.endTransaction() } }

    companion object {
        fun numbers(bytes: ByteArray): FloatArray { val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer(); return FloatArray(b.remaining()).also(b::get) }
        fun JSONArray.objects() = (0 until length()).map(::getJSONObject)
    }
}
