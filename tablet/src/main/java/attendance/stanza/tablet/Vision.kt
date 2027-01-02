package attendance.stanza.tablet

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.channels.FileChannel
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** One model. Fill input, then run. A model is used by one thread at a time. */
class Net(context: Context, file: String, private val name: String, threads: Int, size: Int) {
    private val env = OrtEnvironment.getEnvironment()
    private val session: OrtSession
    val input: FloatBuffer = ByteBuffer.allocateDirect(size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()

    init {
        val options = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(threads); setInterOpNumThreads(1)
            addConfigEntry("session.intra_op.allow_spinning", "0") // waiting threads would only heat the tablet
            addConfigEntry("mlas.disable_kleidiai", "1") // these fast paths trust what the processor says it can do, and crash where it cannot
        }
        val asset = context.assets.openFd(file)
        val model = FileInputStream(asset.fileDescriptor).channel.map(FileChannel.MapMode.READ_ONLY, asset.startOffset, asset.length)
        session = env.createSession(model, options); asset.close()
    }

    fun run(vararg shape: Long): Map<String, FloatArray> {
        input.clear(); input.limit(shape.fold(1L) { a, b -> a * b }.toInt())
        try { OnnxTensor.createTensor(env, input, shape).use { x -> session.run(mapOf(name to x)).use { out -> return out.associate { (k, v) -> val b = (v as OnnxTensor).floatBuffer; k to FloatArray(b.remaining()).also(b::get) } } } }
        finally { input.clear() } // the next picture may be a bigger one
    }
    fun first(vararg shape: Long) = run(*shape).values.first()
}

class Face(val score: Float, val box: Box, val eyes: FloatArray)

/** One look at the camera. Everything after box is only there when state is FACE. */
class Look(val state: State, val box: Box? = null, val turn: Double = 0.0, val nod: Double = 0.0, val points: DoubleArray = NONE, val open: DoubleArray = NONE,
    val real: Double = 0.0, val paper: Double = 0.0, val screen: Double = 0.0, private val mesh: DoubleArray = NONE) {
    enum class State { NONE, MANY, FAR, DARK, FACE }
    private fun within(most: Double) = abs(turn) < most && abs(nod) < most
    /** Good enough to start from. */
    val straight get() = within(0.2)
    /** Turned further, but it still shows who it is. */
    val clear get() = within(0.5)
    fun x(i: Int) = mesh[i * 2]
    fun y(i: Int) = mesh[i * 2 + 1]
    private companion object { val NONE = DoubleArray(0) }
}

/** Finds and reads faces, in the same steps and with the same models as public/face.js. Only the first step differs: a smaller face finder. */
class Vision(context: Context) {
    private val cores = strongCores()
    private val finder = Net(context, "finder.onnx", "input", 2, 3 * SHRUNK * SHRUNK)
    private val mesh = Net(context, "mesh.onnx", "input", 2, 3 * 192 * 192)
    private val iris = Net(context, "iris.onnx", "input", 2, 2 * 3 * 64 * 64)
    private val skin = listOf(Net(context, "fasnet_v2.onnx", "input", 1, 3 * 80 * 80) to 2.7, Net(context, "fasnet_v1se.onnx", "input", 1, 3 * 80 * 80) to 4.0)
    private val who = Net(context, "who.onnx", "input", cores, 3 * 112 * 112)
    private val things = Net(context, "device.onnx", "pixel_values", cores, 3 * WIDE * WIDE)

    fun look(p: Picture): Look {
        val found = faces(p); val f = found.firstOrNull() ?: return Look(Look.State.NONE); val box = f.box
        if (found.size > 1 && found[1].box.area > box.area * 0.5) return Look(Look.State.MANY, box)
        if (box.width < p.width * 0.08 || box.width < 64) return Look(Look.State.FAR, box)
        if (p.brightness(box) < 38) return Look(Look.State.DARK, box)
        val m = points(p, f); val e = eyes(p, m); val s = texture(p, box)
        fun part(a: Int, b: Int): Double { val dx = m[b * 2] - m[a * 2]; val dy = m[b * 2 + 1] - m[a * 2 + 1]; return ((m[2] - m[a * 2]) * dx + (m[3] - m[a * 2 + 1]) * dy) / (dx * dx + dy * dy) }
        return Look(Look.State.FACE, box, part(234, 454) - 0.5, part(10, 152) - 0.55, DoubleArray(Real.RIG.size * 2) { m[Real.RIG[it / 2] * 2 + it % 2] }, e, s[1], s[0], s[2], m)
    }

    /** Every face, the biggest first. */
    fun faces(p: Picture): List<Face> {
        val f = max(1, (max(p.width, p.height) / 320.0).roundToInt()); val w = ((p.width + f - 1) / f + 31) / 32 * 32; val h = ((p.height + f - 1) / f + 31) / 32 * 32
        p.shrink(f, w, h, finder.input)
        val out = finder.run(1, 3, h.toLong(), w.toLong()); val found = ArrayList<Face>()
        for (s in intArrayOf(8, 16, 32)) {
            val cls = out.getValue("cls_$s"); val obj = out.getValue("obj_$s"); val b = out.getValue("bbox_$s"); val k = out.getValue("kps_$s")
            for (i in cls.indices) {
                val score = sqrt(cls[i].coerceIn(0f, 1f) * obj[i].coerceIn(0f, 1f)); if (score <= 0.6f) continue
                val c = i % (w / s); val r = i / (w / s); val z = (s * f).toFloat(); val bw = exp(b[i * 4 + 2]) * z; val bh = exp(b[i * 4 + 3]) * z
                found += Face(score, Box((c + b[i * 4]) * z - bw / 2, (r + b[i * 4 + 1]) * z - bh / 2, bw, bh), FloatArray(4) { (k[i * 10 + it] + if (it % 2 == 0) c else r) * z })
            }
        }
        val keep = ArrayList<Face>()
        for (x in found.sortedByDescending { it.score }) if (keep.all { overlap(x.box, it.box) < 0.3 }) keep += x
        return keep.sortedByDescending { it.box.area }
    }
    private fun overlap(a: Box, b: Box): Float { val i = max(0f, min(a.x + a.width, b.x + b.width) - max(a.x, b.x)) * max(0f, min(a.y + a.height, b.y + b.height) - max(a.y, b.y)); return i / (a.area + b.area - i) }

    /** 468 points on the face as x and y, read from an upright cut-out. */
    private fun points(p: Picture, f: Face): DoubleArray {
        val n = 192; val side = 1.5 * max(f.box.width, f.box.height); val tilt = atan2((f.eyes[3] - f.eyes[1]).toDouble(), (f.eyes[2] - f.eyes[0]).toDouble())
        val c = cos(tilt) * side / n; val s = sin(tilt) * side / n; val cx = f.box.x + f.box.width / 2.0; val cy = f.box.y + f.box.height / 2.0
        val m = doubleArrayOf(c, -s, cx - c * n / 2 + s * n / 2, s, c, cy - s * n / 2 - c * n / 2)
        p.cut(m, n, n, sharp(side / n)) { i, r, g, b -> mesh.input.put(i * 3, r / 255); mesh.input.put(i * 3 + 1, g / 255); mesh.input.put(i * 3 + 2, b / 255) }
        val d = mesh.first(1, 192, 192, 3)
        return DoubleArray(468 * 2) { val x = d[it / 2 * 3]; val y = d[it / 2 * 3 + 1]; if (it % 2 == 0) m[0] * x + m[1] * y + m[2] else m[3] * x + m[4] * y + m[5] }
    }

    /** How open each eye is, from a close-up of both. The model only knows left eyes, so the right one is mirrored. */
    private fun eyes(p: Picture, m: DoubleArray): DoubleArray {
        for ((k, e) in EYES.withIndex()) {
            val lx = m[e[0] * 2]; val ly = m[e[0] * 2 + 1]; val rx = m[e[1] * 2]; val ry = m[e[1] * 2 + 1]; val flip = e[2]
            val size = hypot(rx - lx, ry - ly) * 2.3 / 64; val t = atan2(ry - ly, rx - lx); val c = cos(t) * size; val s = sin(t) * size
            p.cut(doubleArrayOf(c * flip, -s, (lx + rx) / 2 - 32 * c * flip + 32 * s, s * flip, c, (ly + ry) / 2 - 32 * s * flip - 32 * c), 64, 64, sharp(size)) { i, r, g, b ->
                val at = (k * 64 * 64 + i) * 3; iris.input.put(at, r / 255); iris.input.put(at + 1, g / 255); iris.input.put(at + 2, b / 255)
            }
        }
        val d = iris.first(2, 64, 64, 3)
        return DoubleArray(2) { k -> // points 0 to 8 are the lower lid from corner to corner, 9 to 15 the upper lid between them
            fun gap(i: Int, j: Int) = hypot((d[k * 228 + i * 3] - d[k * 228 + j * 3]).toDouble(), (d[k * 228 + i * 3 + 1] - d[k * 228 + j * 3 + 1]).toDouble())
            (1..7).sumOf { gap(it, it + 8) } / 7 / gap(0, 8)
        }
    }

    /** Paper, skin or screen, as the average of two models that see the face and some of what is around it. */
    private fun texture(p: Picture, box: Box): DoubleArray {
        val sum = DoubleArray(3)
        for ((net, scale) in skin) { crop(p, box, scale, net.input); val v = net.first(1, 3, 80, 80); val top = v.max(); val e = DoubleArray(3) { exp((v[it] - top).toDouble()) }; for (i in 0..2) sum[i] += e[i] / e.sum() / skin.size }
        return sum
    }
    /** The square around the face that the skin models were trained on, pushed inside the picture. */
    private fun crop(p: Picture, box: Box, scale: Double, out: FloatBuffer, n: Int = 80) {
        val s = min(min((p.height - 1) / box.height.toDouble(), (p.width - 1) / box.width.toDouble()), scale)
        fun push(mid: Double, length: Double, most: Int): IntArray { var a = mid - length / 2; var b = mid + length / 2; if (a < 0) { b -= a; a = 0.0 }; if (b > most) { a -= b - most; b = most.toDouble() }; val from = max(0, a.toInt()); return intArrayOf(from, min(most, b.toInt()) - from + 1) }
        val (x0, cw) = push(box.x + box.width / 2.0, box.width * s, p.width - 1); val (y0, ch) = push(box.y + box.height / 2.0, box.height * s, p.height - 1); val kx = cw / n.toDouble(); val ky = ch / n.toDouble()
        for (y in 0 until n) {
            val fy = ((y + 0.5) * ky - 0.5).coerceIn(0.0, ch - 1.0); val ya = fy.toInt(); val yb = min(ch - 1, ya + 1); val wy = (fy - ya).toFloat()
            for (x in 0 until n) {
                val fx = ((x + 0.5) * kx - 0.5).coerceIn(0.0, cw - 1.0); val xa = fx.toInt(); val xb = min(cw - 1, xa + 1); val wx = (fx - xa).toFloat(); val i = y * n + x
                val a = p.pixels[(y0 + ya) * p.width + x0 + xa]; val b = p.pixels[(y0 + ya) * p.width + x0 + xb]; val c = p.pixels[(y0 + yb) * p.width + x0 + xa]; val d = p.pixels[(y0 + yb) * p.width + x0 + xb]
                fun mix(q: Int, r: Int, s: Int, t: Int) = (q * (1 - wx) + r * wx) * (1 - wy) + (s * (1 - wx) + t * wx) * wy
                out.put(i, mix(a.blue, b.blue, c.blue, d.blue)); out.put(n * n + i, mix(a.green, b.green, c.green, d.green)); out.put(2 * n * n + i, mix(a.red, b.red, c.red, d.red))
            }
        }
    }

    /** The upright 112 pixel cut-out that shows whose face it is. The model expects the eyes, nose and mouth at fixed places. */
    fun portrait(p: Picture, l: Look): FloatArray {
        val x = doubleArrayOf((l.x(33) + l.x(133)) / 2, (l.x(362) + l.x(263)) / 2, l.x(1), l.x(61), l.x(291)); val y = doubleArrayOf((l.y(33) + l.y(133)) / 2, (l.y(362) + l.y(263)) / 2, l.y(1), l.y(61), l.y(291))
        val mx = x.average(); val my = y.average(); val u = PLACES_X.average(); val v = PLACES_Y.average(); var a = 0.0; var b = 0.0; var n = 0.0
        for (i in 0..4) { val dx = x[i] - mx; val dy = y[i] - my; a += dx * (PLACES_X[i] - u) + dy * (PLACES_Y[i] - v); b += dx * (PLACES_Y[i] - v) - dy * (PLACES_X[i] - u); n += dx * dx + dy * dy }
        a /= n; b /= n; val d = a * a + b * b; val out = FloatArray(3 * 112 * 112)
        p.cut(doubleArrayOf(a / d, b / d, mx - (a * u + b * v) / d, -b / d, a / d, my - (a * v - b * u) / d), 112, 112, sharp(1 / sqrt(d))) { i, r, g, c -> out[i] = r / 127.5f - 1; out[12544 + i] = g / 127.5f - 1; out[25088 + i] = c / 127.5f - 1 }
        return out
    }
    /** 512 numbers that say whose face it is. Only their direction counts, so their length is always 1. */
    fun whose(portrait: FloatArray): FloatArray { who.input.clear(); who.input.put(portrait); return unit(who.first(1, 3, 112, 112)) }

    /** Phones, screens and prints in the picture. */
    fun things(p: Picture): List<Real.Thing> {
        val n = WIDE; val sx = p.width / n.toDouble(); val sy = p.height / n.toDouble()
        p.cut(doubleArrayOf(sx, 0.0, 0.0, 0.0, sy, 0.0), n, n, sharp(max(sx, sy))) { i, r, g, b -> things.input.put(i, r / 255); things.input.put(n * n + i, g / 255); things.input.put(2 * n * n + i, b / 255) }
        val out = things.run(1, 3, WIDE.toLong(), WIDE.toLong()); val logits = out.getValue("logits"); val box = out.getValue("pred_boxes"); val rows = box.size / 4; val kinds = logits.size / rows
        return (0 until rows).flatMap { r -> THINGS.mapNotNull { (k, name) ->
            val score = 1 / (1 + exp(-logits[r * kinds + k].toDouble())); if (score <= 0.25) return@mapNotNull null
            val cx = box[r * 4] * p.width; val cy = box[r * 4 + 1] * p.height; val w = box[r * 4 + 2] * p.width; val h = box[r * 4 + 3] * p.height
            Real.Thing(name, score, cx - w / 2.0, cy - h / 2.0, cx + w / 2.0, cy + h / 2.0)
        } }
    }

    companion object {
        private const val SHRUNK = 512
        /** The detector was made for 640. At 512 it is 2.5 times as fast and found 18 of 20 phones instead of 19, at 416 only 15. */
        private const val WIDE = 512
        private val EYES = arrayOf(intArrayOf(33, 133, -1), intArrayOf(362, 263, 1))
        private val PLACES_X = doubleArrayOf(38.29, 73.53, 56.03, 41.55, 70.73); private val PLACES_Y = doubleArrayOf(51.7, 51.5, 71.74, 92.37, 92.2)
        private val THINGS = mapOf(1 to "person", 17 to "frame", 19 to "book", 38 to "tv", 62 to "phone", 74 to "laptop", 80 to "mirror", 244 to "tablet", 277 to "card", 282 to "paper")
        fun unit(d: FloatArray): FloatArray { var t = 0.0; for (v in d) t += v * v; val n = sqrt(t).toFloat(); return FloatArray(d.size) { d[it] / n } }
        fun mean(list: List<FloatArray>) = unit(FloatArray(list[0].size) { i -> var t = 0f; for (d in list) t += d[i]; t / list.size })
        fun distance(a: FloatArray, b: FloatArray): Double { var t = 0.0; for (i in a.indices) { val d = a[i] - b[i]; t += d * d }; return sqrt(t) }
        /** Tablets mix a few strong cores with weak ones. More threads than strong cores would only wait for the weak ones. */
        private fun strongCores(): Int {
            val speed = (0 until Runtime.getRuntime().availableProcessors()).mapNotNull { runCatching { File("/sys/devices/system/cpu/cpu$it/cpufreq/cpuinfo_max_freq").readText().trim().toLong() }.getOrNull() }
            return (if (speed.isEmpty()) Runtime.getRuntime().availableProcessors() / 2 else speed.count { it >= speed.max() * 0.8 }).coerceIn(2, 4)
        }
    }
}
