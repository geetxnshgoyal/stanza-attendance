package attendance.stanza.tablet

import android.animation.ArgbEvaluator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.MotionEvent
import android.view.View
import android.view.animation.DecelerateInterpolator
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.max
import kotlin.math.min

/**
 * All that people see. A panel in the colours of the Stanza common room works like the shutter of a reception desk: closed
 * it shows the time, it opens to the camera when someone comes, and it closes again with their name where the time was.
 */
class Screen(context: Context, private val store: Store, private val onHold: () -> Unit) : View(context) {
    private enum class Kind(val cover: Float, val ground: Int) { CLOCK(1f, TEAL), CHECK(OPEN, TEAL), NAME(1f, YELLOW), SORRY(0.36f, BLUSH), NOTE(0.36f, TEAL), WAIT(1f, TEAL) }
    private var kind = Kind.WAIT; private var title = ""; private var detail = ""; private var progress = 0f; private var box: RectF? = null
    private var cover = 1f; private var ground = TEAL; private var shown = 1f; private var filled = 0f; private val at = RectF(); private var mover: ValueAnimator? = null
    /** In the dark the screen is dark too, so that it does not light up an empty room all night. */
    var night = false; set(v) { if (field != v) { field = v; if (kind == Kind.CLOCK) move() } }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG); private val text = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { letterSpacing = -0.02f }
    private fun weight(w: Int) = if (Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.DEFAULT, w, false) else Typeface.create(if (w >= 600) "sans-serif-medium" else "sans-serif", if (w >= 700) Typeface.BOLD else Typeface.NORMAL)
    private val strong = weight(700); private val normal = weight(500)
    private val tick = object : Runnable { override fun run() { if (kind == Kind.CLOCK) invalidate(); postDelayed(this, 1000) } }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); post(tick) }
    override fun onDetachedFromWindow() { removeCallbacks(tick); super.onDetachedFromWindow() }

    fun clock(hint: String) = show(Kind.CLOCK, "", hint)
    fun wait(title: String, detail: String) = show(Kind.WAIT, title, detail)
    fun note(title: String, detail: String) = show(Kind.NOTE, title, detail)
    fun name(name: String) = show(Kind.NAME, name, "")
    fun sorry(title: String, detail: String) = show(Kind.SORRY, title, detail)
    /** face is where the face is in a mirrored picture of this size. */
    fun check(text: String, part: Double, face: Box?, width: Int, height: Int) {
        progress = part.toFloat(); val w = this.width; val h = this.height * (1 - OPEN); val k = max(w / width.toFloat(), h / height)
        box = face?.let { val x = w / 2f - (it.x + it.width / 2 - width / 2f) * k; val y = h / 2f + (it.y + it.height / 2 - height / 2f) * k; val rx = it.width * k * 0.62f; val ry = it.height * k * 0.62f; RectF(x - rx, y - ry, x + rx, y + ry) }
        if (kind != Kind.CHECK) { filled = 0f; box?.let(at::set) }
        show(Kind.CHECK, text, "")
    }

    private fun show(k: Kind, t: String, d: String) {
        val changed = k != kind; if (!changed && t == title && d == detail) { invalidate(); return }
        kind = k; title = t; detail = d; contentDescription = listOf(t, d).filter { it.isNotEmpty() }.joinToString(". ")
        if (changed) move() else invalidate()
    }
    private fun move() {
        mover?.cancel(); val c = cover; val g = ground; val to = if (kind == Kind.CLOCK && night) INK else kind.ground; val mix = ArgbEvaluator()
        mover = ValueAnimator.ofFloat(0f, 1f).apply { duration = if (kind == Kind.NAME) 320 else 260; interpolator = DecelerateInterpolator(2f); addUpdateListener { val p = it.animatedFraction; cover = c + (kind.cover - c) * p; ground = mix.evaluate(min(1f, p * 1.5f), g, to) as Int; shown = p; invalidate() }; start() }
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat(); val h = height.toFloat(); val top = h * (1 - cover); val m = min(w, h) * 0.08f; val base = min(w, h); val wide = w - 2 * m
        if (cover < 1f) frame(canvas, top)
        paint.style = Paint.Style.FILL; paint.color = ground; canvas.drawRect(0f, top, w, h, paint)
        if (kind == Kind.CHECK) { filled += (progress - filled) * 0.25f; paint.color = YELLOW; canvas.drawRect(0f, top, w * filled, h, paint) }
        val ink = if (kind == Kind.CLOCK && night) TEAL else INK; val fade = (255 * shown).toInt()
        when (kind) {
            Kind.CLOCK -> {
                val now = store.now().atZone(store.zone()); val drift = (now.minute % 5 - 2) * base * 0.004f // moves a little, so that nothing burns into the screen
                val hint = fit(detail, normal, base * 0.05f, wide, 2, base); val time = now.format(DateTimeFormatter.ofPattern("h:mm", Locale.ENGLISH)); val half = now.format(DateTimeFormatter.ofPattern("a", Locale.ENGLISH)).lowercase()
                draw(canvas, fit(now.format(DateTimeFormatter.ofPattern("EEEE, d MMMM", Locale.ENGLISH)), normal, base * 0.05f, wide, 1, base), m + drift, m + drift, ink, fade)
                text.typeface = strong; text.letterSpacing = -0.05f; text.textSize = 100f; val size = min(h * 0.5f, 100f * wide / (text.measureText(time) + 34f + text.measureText(half) * 0.3f)); text.textSize = size
                text.color = ink; text.alpha = fade; val y = h - m - hint.height - base * 0.07f + drift; val x = m - size * 0.04f + drift
                canvas.drawText(time, x, y, text); val after = x + text.measureText(time) + size * 0.1f; text.textSize = size * 0.24f; text.letterSpacing = -0.02f; canvas.drawText(half, after, y, text)
                draw(canvas, hint, m + drift, h - m - hint.height + drift, ink, fade)
            }
            Kind.NAME -> {
                val name = fit(title, strong, h * 0.4f, wide, 3, h * 0.62f); tick(canvas, m, m, base * 0.17f); draw(canvas, name, m, h - m * 0.7f - name.height, INK, fade)
            }
            Kind.CHECK -> { val t = fit(title, strong, base * 0.08f, wide, 2, h * OPEN * 0.8f); draw(canvas, t, m, top + (h * OPEN - t.height) / 2, INK, fade) }
            else -> {
                val t = fit(title, strong, base * 0.085f, wide, 2, h * 0.2f); val d = fit(detail, normal, base * 0.045f, wide, 4, h * 0.2f); val gap = base * 0.02f; val all = t.height + (if (detail.isEmpty()) 0f else gap + d.height)
                val y = if (kind == Kind.WAIT) h - m - all else h * (1 - kind.cover) + (h * kind.cover - all) / 2 + (top - h * (1 - kind.cover))
                draw(canvas, t, m, y, INK, fade); if (detail.isNotEmpty()) draw(canvas, d, m, y + t.height + gap, INK, fade)
            }
        }
        if (kind == Kind.CHECK) postInvalidateOnAnimation()
    }

    /** The text as large as it goes without breaking a word, in at most this many lines. */
    private fun fit(s: String, face: Typeface, largest: Float, wide: Float, lines: Int, high: Float): StaticLayout {
        text.typeface = face; text.letterSpacing = if (face == strong) -0.03f else -0.01f; text.textSize = largest; var out = lay(s, wide)
        val word = { s.split(' ').maxOf { text.measureText(it) } }
        while (text.textSize > 12f && (word() > wide || out.lineCount > lines || out.height > high)) { text.textSize *= 0.94f; out = lay(s, wide) }
        return out
    }
    private fun lay(s: String, wide: Float) = TextPaint(text).let { p -> StaticLayout.Builder.obtain(s, 0, s.length, p, wide.toInt()).setLineSpacing(0f, if (p.typeface == strong) 0.92f else 1.05f).setIncludePad(false).setBreakStrategy(Layout.BREAK_STRATEGY_BALANCED).build() }
    private fun draw(canvas: Canvas, l: StaticLayout, x: Float, y: Float, color: Int, alpha: Int) { l.paint.color = color; l.paint.alpha = alpha; canvas.save(); canvas.translate(x, y); l.draw(canvas); canvas.restore() }

    /** White corners that follow the face. */
    private fun frame(canvas: Canvas, bottom: Float) {
        val b = box?.takeIf { kind == Kind.CHECK } ?: return; val p = 0.35f
        at.set(at.left + (b.left - at.left) * p, at.top + (b.top - at.top) * p, at.right + (b.right - at.right) * p, at.bottom + (b.bottom - at.bottom) * p)
        val r = min(at.width(), at.height()) * 0.16f; val l = r * 1.7f; paint.style = Paint.Style.STROKE; paint.strokeCap = Paint.Cap.ROUND; paint.strokeWidth = min(width, height) * 0.011f; paint.color = Color.WHITE
        canvas.save(); canvas.clipRect(0f, 0f, width.toFloat(), bottom)
        for ((sx, sy) in arrayOf(1f to 1f, -1f to 1f, 1f to -1f, -1f to -1f)) { // each corner is a quarter circle with two short ends
            val x = if (sx > 0) at.left else at.right; val y = if (sy > 0) at.top else at.bottom
            corner.rewind(); corner.moveTo(x, y + sy * l); corner.lineTo(x, y + sy * r); corner.quadTo(x, y, x + sx * r, y); corner.lineTo(x + sx * l, y); canvas.drawPath(corner, paint)
        }
        canvas.restore()
    }
    private val corner = Path()
    /** The tick that draws itself next to the name. */
    private fun tick(canvas: Canvas, x: Float, y: Float, size: Float) {
        val whole = Path().apply { moveTo(x + size * 0.04f, y + size * 0.55f); lineTo(x + size * 0.36f, y + size * 0.86f); lineTo(x + size * 0.98f, y + size * 0.16f) }; val part = Path(); val length = PathMeasure(whole, false)
        length.getSegment(0f, length.length * shown, part, true); paint.style = Paint.Style.STROKE; paint.strokeCap = Paint.Cap.ROUND; paint.strokeJoin = Paint.Join.ROUND; paint.strokeWidth = size * 0.15f; paint.color = INK; canvas.drawPath(part, paint)
    }

    // Staff open the menu by holding a finger on the screen. Nothing on it says so.
    private val hold = Runnable { performLongClick() }
    override fun performLongClick(): Boolean { onHold(); return true }
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) { MotionEvent.ACTION_DOWN -> postDelayed(hold, 3000); MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> removeCallbacks(hold) }
        return true
    }

    companion object {
        /** How much of the height the panel keeps while the camera is open. */
        const val OPEN = 0.24f
        val TEAL = Color.rgb(34, 195, 163); val YELLOW = Color.rgb(251, 201, 31); val INK = Color.rgb(16, 51, 45); val BLUSH = Color.rgb(255, 217, 210); val PALE = Color.rgb(236, 249, 245)
    }
}
