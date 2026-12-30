package attendance.stanza.tablet

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.widget.FrameLayout
import android.widget.ImageView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.IntBuffer
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.random.Random

/** Only in the version for testing: recorded pictures instead of the camera, from the app's own folder clips/<name>. */
class Replay(private val folder: File, private val now: () -> Long = SystemClock::elapsedRealtime) : Eye {
    private var pictures = listOf<File>(); private var still: Bitmap? = null; private var from = 0L; private var last = -1L; private var turn = List(6) { 0.0 }
    var shown: (Bitmap) -> Unit = {}
    /** A clip plays back and forth at 10 pictures a second. wave: one picture, waved about. */
    fun play(name: String, wave: Boolean = false, at: Int = 5) {
        val f = File(folder, name); val list = if (f.isDirectory) f.listFiles()!!.filter { !it.name.startsWith(".") }.sorted() else listOfNotNull(f.takeIf { it.exists() })
        still = if (wave) list[min(at, list.size - 1)].let { BitmapFactory.decodeFile(it.path) } else null; pictures = if (wave) emptyList() else list; from = now(); last = -1; turn = List(6) { Random.nextDouble() * 2 * PI }
    }
    override fun next(): Picture? {
        while (true) { val step = (now() - from) / 100; if (step != last) { last = step; break }; Thread.sleep(1) }
        val s = still; val n = pictures.size
        val bitmap = if (s != null) Bitmap.createBitmap(size(s.width, s.height), size(s.height, s.width), Bitmap.Config.ARGB_8888).also { b ->
            val t = (now() - from) / 1000.0; val W = b.width.toFloat(); val H = b.height.toFloat()
            fun w(k: Int, hz: Double, a: Double) = (a * sin(turn[k] + t * hz * 2 * PI)).toFloat()
            Canvas(b).apply { drawColor(Color.rgb(119, 119, 119)); concat(Matrix().apply { setValues(floatArrayOf(1 + w(0, .4, .05), w(2, .6, .05), W / 2 + w(4, .8, W * .02), w(1, .5, .04), 1 + w(3, .3, .05), H / 2 + w(5, .9, H * .02), 0f, 0f, 1f)) }); drawBitmap(s, null, android.graphics.RectF(-W / 2, -H / 2, W / 2, H / 2), Paint(Paint.FILTER_BITMAP_FLAG)) }
        } else if (n == 0) Bitmap.createBitmap(1280, 720, Bitmap.Config.ARGB_8888).also { it.eraseColor(Color.rgb(150, 160, 160)) }
        else { val k = (last % max(1, 2 * n - 2)).toInt(); load(pictures[if (k < n) k else 2 * n - 2 - k]) }
        shown(bitmap)
        return picture(bitmap)
    }
    companion object {
        fun size(a: Int, b: Int) = (a * min(1.0, 1280.0 / max(a, b))).toInt()
        fun load(f: File): Bitmap = BitmapFactory.decodeFile(f.path).let { b -> if (max(b.width, b.height) <= 1280) b else Bitmap.createScaledBitmap(b, size(b.width, b.height), size(b.height, b.width), true) }
        fun picture(b: Bitmap) = Picture(b.width, b.height).also { b.copy(Bitmap.Config.ARGB_8888, false).copyPixelsToBuffer(IntBuffer.wrap(it.pixels)) }
    }
}

object Extra {
    /** The normal app, looking at clips/<name in clips/now.txt> as soon as that file exists. */
    fun eye(activity: MainActivity, root: FrameLayout): Eye? {
        val folder = File(activity.filesDir, "clips"); val now = File(folder, "now.txt"); if (!now.exists()) return null
        val view = ImageView(activity).apply { scaleType = ImageView.ScaleType.CENTER_CROP; scaleX = -1f }; root.addView(view, 0); val replay = Replay(folder); var had = ""
        replay.shown = { b -> view.post { view.setImageBitmap(b) } }
        Thread { while (true) { val t = runCatching { now.readText().trim() }.getOrDefault(""); if (t != had) { had = t; val (name, how) = "$t ".split(' '); runCatching { replay.play(name, how == "wave") } }; Thread.sleep(50) } }.start()
        return replay
    }
}

/** Judges a list of clips without any screen, or reads single pictures. adb shell am start -n …/.Judge --es list list.txt --ef speed 3 */
class Judge : Activity() {
    override fun onCreate(state: Bundle?) { super.onCreate(state); window.addFlags(128); setContentView(ImageView(this)); val list = intent.getStringExtra("list")!!; val speed = intent.getFloatExtra("speed", 1f); val out = File(getExternalFilesDir(null), "$list.json"); out.delete()
        Thread { try { val r = if (list.startsWith("read")) read(File(getExternalFilesDir(null), list)) else judge(File(getExternalFilesDir(null), list), speed, intent.getStringExtra("level") ?: "normal"); File(out.path + "~").apply { writeText(r.toString()); renameTo(out) }; Log.i("Judge", "done $list") } catch (e: Throwable) { Log.e("Judge", "failed", e) } ; finishAndRemoveTask(); Process.killProcess(Process.myPid()) }.start()
    }
    private class Quiet : Ui {
        override fun waiting(closer: Boolean) = Unit
        override fun checking(text: String, progress: Double, box: Box?, picture: Picture) { looks++ }
        override fun closed() = Unit
        override fun marked(who: Store.Student, mark: Store.Mark, face: Bitmap?) = Unit
        override fun sorry(title: String, detail: String, sound: Boolean) = Unit
        override fun connect(title: String, detail: String) = Unit
        override fun code(text: String) = Unit
        override val busy = false; var looks = 0
    }
    private fun judge(list: File, speed: Float, level: String): JSONArray {
        val folder = File(filesDir, "clips"); val zero = SystemClock.elapsedRealtimeNanos(); val now = { ((SystemClock.elapsedRealtimeNanos() - zero) / 1e6 * speed).toLong() }
        val replay = Replay(folder, now); val ui = Quiet(); val s = Scanner(Vision(this), replay, Store(this), ui, now) {}; val all = JSONArray()
        for (line in list.readLines().filter { it.isNotBlank() }) {
            val (name, how) = "$line ".split(' '); replay.play(name, how == "wave"); val t = now(); ui.looks = 0
            var there = t; val p = s.person(level) { if (it.state == Look.State.FACE) there = now(); now() - t > 27_000 || now() - there > 6_000 }; val r = p?.readings; val took = (now() - t) / 1000.0
            all.put(JSONObject().put("id", line.trim()).put("verdict", p?.verdict ?: "noface").put("looks", ui.looks).put("took", took).put("rate", ui.looks / took).apply { r?.let { put("n", it.n).put("real", it.real).put("paper", it.paper).put("screen", it.screen).put("device", it.device ?: -1).put("move", it.move).put("seconds", it.seconds) }; p?.numbers?.let { put("numbers", JSONArray(it.map(Float::toDouble))) } })
            Log.i("Judge", "${all.length()} ${all.getJSONObject(all.length() - 1).let { "${it["verdict"]} ${it["took"]} ${it["rate"]} ${line.takeLast(40)}" }}")
        }
        return all
    }
    private fun read(list: File): JSONArray {
        val v = Vision(this); val all = JSONArray(); val folder = File(filesDir, "clips")
        for (name in list.readLines().filter { it.isNotBlank() }) {
            val p = Replay.picture(Replay.load(File(folder, name))); val times = JSONObject(); fun <T> time(k: String, f: () -> T): T { val t = System.nanoTime(); return f().also { times.put(k, (System.nanoTime() - t) / 1e6) } }
            time("find") { v.faces(p) }; val l = time("look") { v.look(p) }; val o = JSONObject().put("id", name).put("state", l.state.name).put("times", times); all.put(o)
            l.box?.let { o.put("box", JSONArray(listOf(it.x, it.y, it.width, it.height).map(Float::toDouble))) }; if (l.state != Look.State.FACE) continue
            val cut = v.portrait(p, l); o.put("numbers", JSONArray(time("whose") { v.whose(cut) }.map(Float::toDouble))); val found = time("things") { v.things(p) }
            o.put("turn", l.turn).put("nod", l.nod).put("points", JSONArray(l.points.toList())).put("open", JSONArray(l.open.toList())).put("real", l.real).put("paper", l.paper).put("screen", l.screen).put("things", JSONArray(found.map { "${it.name} ${"%.2f".format(it.score)}" })).put("holder", Real.holder(found, l.box!!))
        }
        return all
    }
}
