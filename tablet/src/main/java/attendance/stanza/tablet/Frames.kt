package attendance.stanza.tablet

import android.os.SystemClock
import androidx.camera.core.ImageProxy
import com.google.zxing.BinaryBitmap
import com.google.zxing.LuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.nio.ByteOrder

/** Hands the newest camera picture to the scanner. Pictures that come while it is busy are dropped. */
class Frames : Eye {
    private val turn = Object(); private var fresh: Picture? = null; private var spare: Picture? = null; private var held: Picture? = null
    @Volatile private var last = SystemClock.elapsedRealtime()
    fun age() = SystemClock.elapsedRealtime() - last

    fun put(image: ImageProxy) {
        val p = synchronized(turn) { spare.also { spare = null } }?.takeIf { it.width == image.width && it.height == image.height } ?: Picture(image.width, image.height)
        val plane = image.planes[0]; val row = plane.rowStride / 4; val from = plane.buffer.order(ByteOrder.LITTLE_ENDIAN).asIntBuffer()
        for (y in 0 until p.height) { from.position(y * row); from.get(p.pixels, y * p.width, p.width) }
        synchronized(turn) { fresh?.let { spare = it }; fresh = p; last = SystemClock.elapsedRealtime(); turn.notifyAll() }
    }
    override fun next(): Picture? = synchronized(turn) {
        if (fresh == null) turn.wait(1000)
        val p = fresh ?: return null
        fresh = null; if (spare == null) spare = held; held = p; p
    }
}

/** The text of a QR code in the picture, if there is one. */
fun Picture.code(): String? {
    val light = ByteArray(pixels.size) { pixels[it].green.toByte() }
    val source = object : LuminanceSource(width, height) {
        override fun getMatrix() = light
        override fun getRow(y: Int, row: ByteArray?) = (row?.takeIf { it.size >= width } ?: ByteArray(width)).also { light.copyInto(it, 0, y * width, (y + 1) * width) }
    }
    return try { QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source))).text } catch (_: ReaderException) { null }
}
