package attendance.stanza.tablet

import android.graphics.Bitmap
import java.nio.FloatBuffer
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** A camera picture. Every pixel is one Int with red in the lowest byte, the way Android's RGBA buffers read. */
class Picture(val width: Int, val height: Int) {
    val pixels = IntArray(width * height)
    fun copyTo(other: Picture) = pixels.copyInto(other.pixels)
}

inline val Int.red get() = this and 255
inline val Int.green get() = this shr 8 and 255
inline val Int.blue get() = this shr 16 and 255

class Box(val x: Float, val y: Float, val width: Float, val height: Float) { val area get() = width * height }

/** Samples per side that are needed so that shrinking by this much does not skip pixels. */
fun sharp(scale: Double) = min(4, max(1, scale.roundToInt()))

/**
 * Cuts a turned and resized piece out of a picture. m maps a place in the piece to a place in the picture:
 * x = m0*u + m1*v + m2, y = m3*u + m4*v + m5. Every new pixel is the average of k by k samples; outside is black.
 */
inline fun Picture.cut(m: DoubleArray, w: Int, h: Int, k: Int, put: (at: Int, r: Float, g: Float, b: Float) -> Unit) {
    val part = 1.0 / k; val share = 1f / (k * k)
    for (v in 0 until h) for (u in 0 until w) {
        var r = 0f; var g = 0f; var b = 0f
        for (j in 0 until k) for (i in 0 until k) {
            val a = u + (i + 0.5) * part; val c = v + (j + 0.5) * part
            val x = m[0] * a + m[1] * c + m[2] - 0.5; val y = m[3] * a + m[4] * c + m[5] - 0.5
            val x0 = floor(x).toInt(); val y0 = floor(y).toInt(); val fx = (x - x0).toFloat(); val fy = (y - y0).toFloat()
            for (q in 0..3) {
                val px = x0 + (q and 1); val py = y0 + (q shr 1)
                if (px < 0 || py < 0 || px >= width || py >= height) continue
                val s = (if (q and 1 == 0) 1 - fx else fx) * (if (q shr 1 == 0) 1 - fy else fy); val p = pixels[py * width + px]
                r += s * p.red; g += s * p.green; b += s * p.blue
            }
        }
        put(v * w + u, r * share, g * share, b * share)
    }
}

/** The whole picture, f times smaller, as blue, green and red planes with black below and to the right. */
fun Picture.shrink(f: Int, w: Int, h: Int, out: FloatBuffer) {
    val size = w * h; val share = 1f / (f * f)
    for (v in 0 until h) for (u in 0 until w) {
        var r = 0; var g = 0; var b = 0
        for (y in v * f until min(height, (v + 1) * f)) { val row = y * width; for (x in u * f until min(width, (u + 1) * f)) { val p = pixels[row + x]; r += p.red; g += p.green; b += p.blue } }
        val i = v * w + u; out.put(i, b * share); out.put(size + i, g * share); out.put(2 * size + i, r * share)
    }
}

fun Picture.brightness(box: Box): Double {
    val x1 = max(0, box.x.toInt()); val y1 = max(0, box.y.toInt()); val x2 = min(width, (box.x + box.width).toInt()); val y2 = min(height, (box.y + box.height).toInt())
    var t = 0.0; var n = 0
    for (y in y1 until y2 step 4) for (x in x1 until x2 step 4) { val p = pixels[y * width + x]; t += 0.3 * p.red + 0.59 * p.green + 0.11 * p.blue; n++ }
    return if (n == 0) 0.0 else t / n
}

/** A square picture of the face for the card, the way it is seen in a mirror, like the camera picture behind it. */
fun Picture.portrait(box: Box, n: Int = 240): Bitmap {
    val side = max(box.width, box.height) * 1.6; val k = side / n; val out = IntArray(n * n)
    cut(doubleArrayOf(-k, 0.0, box.x + box.width / 2 + side / 2, 0.0, k, box.y + box.height / 2 - side / 2), n, n, sharp(k)) { i, r, g, b -> out[i] = 255 shl 24 or (r.toInt() shl 16) or (g.toInt() shl 8) or b.toInt() }
    return Bitmap.createBitmap(out, n, n, Bitmap.Config.ARGB_8888)
}
