package attendance.stanza.tablet

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * Real face, or a photo or screen of one? The same rules and limits as public/real.js, where they are explained.
 * They have to stay the same in both. test/tablet.test.js compares the limits.
 */
object Real {
    enum class Says { REAL, FAKE, LOOK }
    /** lids, turn and size are only for the security log: how much of a blink and a turn there was at best, and the distance between the eyes. */
    class Readings(val n: Int, val real: Double, val paper: Double, val screen: Double, val device: Double?, val move: Double, val seconds: Double, val lids: Double = 1.0, val turn: Double = 0.0, val size: Double = 0.0)
    class Verdict(val says: Says, val reason: String? = null)

    private const val FAKE = 0.5; private const val DEVICE = 0.4; private const val SURE = 0.8; private const val SIDE = 0.35; private const val BLINK = 1.5
    private const val WANDER = 0.06; private const val USUAL = 0.1; private const val SHUT = 0.7; private const val OPEN = 0.88; private const val BLINK_MS = 550; private const val JERK = 0.2
    /** For a head that keeps still. */
    private object Calm { const val SHUT = 0.84; const val OPEN = 0.9; const val BLINK_MS = 800; const val MOVED = 0.05; const val SIDE = 0.25; const val TIMES = 5 }

    fun decide(r: Readings, level: String): Verdict {
        val device = r.device ?: 0.0
        if (level == "off") return Verdict(if (r.n >= 3) Says.REAL else Says.LOOK)
        if (device >= DEVICE) return Verdict(Says.FAKE, "screen")
        if ((r.n >= 8 && r.real < FAKE / 2) || (r.n >= 14 && r.real < FAKE)) return Verdict(Says.FAKE, if (r.paper > r.screen) "photo" else "screen")
        val (real, move) = if (level == "strict") 0.8 to 1.2 else 0.5 to 1.0
        val need = move * (if (r.real < SURE) 1.4 else 1.0) // less certain skin needs more proof
        return Verdict(if (r.device != null && r.n >= 8 && r.real >= real && r.move >= need) Says.REAL else Says.LOOK)
    }

    /** Points spread over the 468 point face mesh, ending with the four eye corners. */
    val RIG = intArrayOf(10, 338, 297, 109, 67, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 2, 98, 327, 129, 358, 234, 454, 127, 356, 93, 323, 132, 361, 58, 288, 172, 397, 152, 148, 377, 50, 280, 205, 425, 117, 346, 123, 352, 70, 300, 105, 334, 33, 133, 362, 263)

    class Seen(val t: Long, val points: DoubleArray, val open: DoubleArray, val side: Double)
    private class Skin(val real: Double, val paper: Double, val screen: Double)

    private fun at(list: DoubleArray, part: Double): Double { val s = list.sortedArray(); return s[min(s.size - 1, (s.size * part).toInt())] }

    /** The best flat stretch, turn and shift from points a to points b, as six numbers. */
    private fun flat(a: DoubleArray, b: DoubleArray): DoubleArray {
        val m = Array(3) { DoubleArray(3) }; val x = DoubleArray(3); val y = DoubleArray(3); val r = DoubleArray(3)
        for (i in a.indices step 2) {
            r[0] = a[i]; r[1] = a[i + 1]; r[2] = 1.0
            for (j in 0..2) { for (k in 0..2) m[j][k] += r[j] * r[k]; x[j] += r[j] * b[i]; y[j] += r[j] * b[i + 1] }
        }
        fun solve(right: DoubleArray): DoubleArray {
            val s = Array(3) { doubleArrayOf(m[it][0], m[it][1], m[it][2], right[it]) }
            for (i in 0..2) {
                val best = (i..2).maxBy { abs(s[it][i]) }; val t = s[i]; s[i] = s[best]; s[best] = t
                for (j in 0..2) if (j != i) { val f = s[j][i] / s[i][i]; for (k in i..3) s[j][k] -= f * s[i][k] }
            }
            return DoubleArray(3) { s[it][3] / s[it][it] }
        }
        return solve(x) + solve(y)
    }
    private fun between(p: DoubleArray): Double { val n = p.size; return hypot(p[n - 2] - p[n - 8], p[n - 1] - p[n - 7]) } // the outer corners of the eyes
    private fun travel(a: DoubleArray, b: DoubleArray): Double { var t = 0.0; for (i in a.indices step 2) t += hypot(b[i] - a[i], b[i + 1] - a[i + 1]); return t / (a.size / 2) / between(a) }

    private fun usual(looks: List<Seen>) = DoubleArray(2) { k -> at(DoubleArray(looks.size) { looks[it].open[k] }, 0.5) }
    fun blinked(looks: List<Seen>): Boolean {
        val usual = usual(looks); if (min(usual[0], usual[1]) < USUAL) return false
        val v = DoubleArray(looks.size) { max(looks[it].open[0] / usual[0], looks[it].open[1] / usual[1]) }
        val moved = DoubleArray(looks.size) { if (it == 0) 0.0 else travel(looks[it - 1].points, looks[it].points) }
        val trembling = at(DoubleArray(looks.size - 1) { abs(v[it + 1] - v[it]) }, 0.5)
        fun shut(i: Int, limit: Double, most: Int): IntRange? { // from the last open look to the next one, if that is short enough
            val a = (i - 1 downTo 0).firstOrNull { v[it] > limit } ?: return null; val b = (i until looks.size).firstOrNull { v[it] > limit } ?: return null
            return (a..b).takeIf { looks[b].t - looks[a].t <= most }
        }
        return looks.indices.any { i ->
            if (v[i] < SHUT && moved[i] <= JERK && !(i + 1 < looks.size && moved[i + 1] > JERK) && shut(i, OPEN, BLINK_MS) != null) return@any true
            v[i] < Calm.SHUT && 1 - v[i] >= Calm.TIMES * trembling && shut(i, Calm.OPEN, Calm.BLINK_MS)?.all { moved[it] <= Calm.MOVED && looks[it].side <= Calm.SIDE } == true
        }
    }
    fun wander(looks: List<Seen>): Double {
        val ref = looks[looks.size shr 1].points; val width = between(ref); val n = looks.size
        val laid = looks.map { s -> val q = s.points; val f = flat(q, ref); DoubleArray(q.size) { i -> if (i % 2 == 1) f[3] * q[i - 1] + f[4] * q[i] + f[5] else f[0] * q[i] + f[1] * q[i + 1] + f[2] } }
        val c = DoubleArray(n); var t = 0.0
        for (k in ref.indices) {
            for (i in 0 until n) { var s = 0.0; var m = 0; for (j in max(0, i - 1)..min(n - 1, i + 1)) { s += laid[j][k]; m++ }; c[i] = s / m }
            t += at(c, 0.92) - at(c, 0.08)
        }
        return t / ref.size / width
    }

    /** Collects looks at one person over time and sums them up as readings. now is in milliseconds. */
    class Watch(private val now: () -> Long) {
        private val from = now(); private val skin = ArrayList<Skin>(); private var looks = listOf<Seen>(); private var blink = Long.MIN_VALUE / 2
        private var lids = 1.0; private var turned = 0.0; private var size = 0.0
        @Volatile private var device: Double? = null
        fun add(real: Double, paper: Double, screen: Double, turn: Double, nod: Double, points: DoubleArray, open: DoubleArray) {
            val all = looks + Seen(now(), points, open, max(abs(turn), abs(nod)))
            looks = all.filterIndexed { i, s -> s.t > now() - 2100 || (i >= all.size - 8 && s.t > now() - 5000) }
            if (looks.size >= 8 && blinked(looks)) blink = now()
            if (abs(turn) < SIDE && abs(nod) < SIDE) skin += Skin(real, paper, screen)
        }
        fun device(score: Double) { device = max(device ?: 0.0, score) }
        fun readings(): Readings {
            val last = skin.takeLast(14); fun mean(of: (Skin) -> Double) = if (last.isEmpty()) 0.0 else last.sumOf(of) / last.size
            val turn = if (looks.size < 8) 0.0 else wander(looks) / WANDER; val move = if (looks.size < 8) 0.0 else max(turn, if (now() - blink < 4000) BLINK else 0.0)
            if (looks.size >= 8) {
                val l = looks.last(); val usual = usual(looks); size = between(l.points); turned = max(turned, turn)
                if (travel(looks[looks.size - 2].points, l.points) <= JERK) lids = min(lids, max(l.open[0] / usual[0], l.open[1] / usual[1]))
            }
            return Readings(skin.size, mean { it.real }, mean { it.paper }, mean { it.screen }, device, move, (now() - from) / 1000.0, lids, turned, size)
        }
    }

    /** What the detector saw, with its sides in pixels of the picture. */
    class Thing(val name: String, val score: Double, val x1: Double, val y1: Double, val x2: Double, val y2: Double)
    private val HELD = setOf("phone", "tablet", "laptop", "book", "card", "paper"); private val WALL = setOf("tv", "frame", "mirror")
    /** Is there a phone, screen or print that holds this face? */
    fun holder(found: List<Thing>, f: Box): Double {
        fun inside(b: Thing) = max(0.0, min(b.x2, (f.x + f.width).toDouble()) - max(b.x1, f.x.toDouble())) * max(0.0, min(b.y2, (f.y + f.height).toDouble()) - max(b.y1, f.y.toDouble())) > 0.75 * f.area
        var best = 0.0
        for (b in found) {
            if ((b.name !in HELD && b.name !in WALL) || !inside(b) || (b.x2 - b.x1) * (b.y2 - b.y1) < 1.1 * f.area) continue
            // Someone standing in front of a television or picture reaches out of its box. A face shown on it does not.
            if (b.name in WALL && found.any { it.name == "person" && it.score > 0.4 && inside(it) && it.y2 > b.y2 + f.height * 0.35 }) continue
            best = max(best, b.score)
        }
        return best
    }
}
