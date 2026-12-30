package attendance.stanza.tablet

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.MotionEvent
import android.view.View
import android.view.animation.DecelerateInterpolator
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.max
import kotlin.math.min

/**
 * All that people see: the camera, day and night, under the two logos and the name of the hostel. After a scan a card
 * shows the student for a moment. Otherwise there is at most a short line, for example outside of the hours.
 */
class Screen(context: Context, private val store: Store, private val onHold: () -> Unit) : View(context) {
    private enum class Kind { IDLE, CHECK, CARD, SORRY, NOTE, WAIT }
    private var kind = Kind.WAIT; private var title = ""; private var detail = ""; private var progress = 0f; private var box: RectF? = null
    private var who: Store.Student? = null; private var mark: Store.Mark? = null; private var face: Bitmap? = null
    private var shown = 1f; private var filled = 0f; private var high = 0f; private var before = 0f; private val at = RectF(); private var mover: ValueAnimator? = null
    private var place = ""
    private val nst = BitmapFactory.decodeResource(resources, R.drawable.nst); private val stanza = BitmapFactory.decodeResource(resources, R.drawable.stanza)

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG); private val text = TextPaint(Paint.ANTI_ALIAS_FLAG)
    private fun weight(w: Int) = if (Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.DEFAULT, w, false) else Typeface.create(if (w >= 600) "sans-serif-medium" else "sans-serif", if (w >= 700) Typeface.BOLD else Typeface.NORMAL)
    private val strong = weight(700); private val normal = weight(500)
    /** Reads the name of the hostel again. */
    fun refresh() { place = store["hostel"] ?: ""; invalidate() }
    /** Only the camera, with a short line if there is something to say. */
    fun idle(hint: String) = show(Kind.IDLE, hint, "")
    fun wait(title: String, detail: String) = show(Kind.WAIT, title, detail)
    fun note(title: String, detail: String) = show(Kind.NOTE, title, detail)
    fun sorry(title: String, detail: String) = show(Kind.SORRY, title, detail)
    fun card(student: Store.Student, m: Store.Mark, picture: Bitmap?) { who = student; mark = m; face = picture; show(Kind.CARD, student.name, (if (m.first) "Marked at " else "Already marked at ") + hour(m.time)) }
    /** face is where the face is in a mirrored picture of this size. */
    fun check(text: String, part: Double, face: Box?, width: Int, height: Int) {
        progress = part.toFloat(); val s = stage(this.width, this.height); val k = max(s.width() / width.toFloat(), s.height() / height.toFloat())
        box = face?.let { val x = s.exactCenterX() - (it.x + it.width / 2 - width / 2f) * k; val y = s.exactCenterY() + (it.y + it.height / 2 - height / 2f) * k; val rx = it.width * k * 0.62f; val ry = it.height * k * 0.62f; RectF(x - rx, y - ry, x + rx, y + ry) }
        if (kind != Kind.CHECK) { filled = 0f; box?.let(at::set) }
        show(Kind.CHECK, text, "")
    }
    private fun show(k: Kind, t: String, d: String) {
        val changed = k != kind; if (!changed && t == title && d == detail) { invalidate(); return }
        kind = k; title = t; detail = d; contentDescription = listOf(t, d).filter { it.isNotEmpty() }.joinToString(". ")
        if (!changed) return invalidate()
        mover?.cancel(); before = high
        mover = ValueAnimator.ofFloat(0f, 1f).apply { duration = if (k == Kind.CARD) 340 else 220; interpolator = DecelerateInterpolator(2f); addUpdateListener { shown = it.animatedFraction; invalidate() }; start() }
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat(); val h = height.toFloat(); val base = min(w, h)
        if (kind == Kind.WAIT) { high = 0f; return cover(canvas, w, h, base) }
        val s = stage(width, height)
        if (kind == Kind.CHECK) frame(canvas, s)
        header(canvas, w, h, base); if (kind == Kind.IDLE && title.isEmpty()) high = 0f else card(canvas, s, base)
        if (kind == Kind.CHECK) postInvalidateOnAnimation()
    }

    /** While the app starts, or cannot. */
    private fun cover(canvas: Canvas, w: Float, h: Float, base: Float) {
        canvas.drawColor(INFINITY); val m = base * 0.08f; val wide = w - 2 * m; val hint = fit(detail, normal, base * 0.05f, wide, 3, base * 0.3f); val t = fit(title, strong, base * 0.085f, wide, 2, h * 0.3f)
        draw(canvas, t, m, h - m - hint.height - t.height - base * 0.02f, Color.WHITE); draw(canvas, hint, m, h - m - hint.height, Color.WHITE)
    }

    /** The logos, and the name of the hostel in a blue band under them. On a wide screen the band stands beside them. */
    private fun header(canvas: Canvas, w: Float, h: Float, base: Float) {
        val row = base * LOGOS; paint.style = Paint.Style.FILL; paint.color = Color.WHITE; canvas.drawRect(0f, 0f, w, row, paint)
        val a = row * 0.52f; val b = row * 0.68f; val gap = row * 0.3f; val one = a * nst.width / nst.height; val two = b * stanza.width / stanza.height; val all = one + two + gap * 2
        val beside = w > h; var x = if (beside) gap else (w - all) / 2
        canvas.drawBitmap(nst, null, RectF(x, (row - a) / 2, x + one, (row + a) / 2), paint); x += one + gap
        paint.color = LINE; canvas.drawRect(x, row * 0.25f, x + max(2f, row * 0.02f), row * 0.75f, paint); x += gap
        canvas.drawBitmap(stanza, null, RectF(x, (row - b) / 2, x + two, (row + b) / 2), paint)
        val r = if (beside) RectF(x + two + gap, 0f, w, row) else RectF(0f, row, w, row + base * BAND); paint.color = INFINITY; canvas.drawRect(r, paint)
        if (place.isNotEmpty()) { val t = fit(place, strong, base * 0.06f, r.width() - gap * 2, 1, r.height(), Layout.Alignment.ALIGN_CENTER); draw(canvas, t, r.left + gap, r.centerY() - t.height / 2f, Color.WHITE) }
    }

    private fun card(canvas: Canvas, s: Rect, short: Float) {
        val base = short * (if (width > height) 0.72f else if (kind == Kind.CARD) 0.84f else 1f) // so that the face stays in view above it
        val m = base * 0.04f; val wide = min(s.width() - 2 * m, if (width > height) base * 1.1f else short * 0.92f); val pad = base * 0.04f; val inner = wide - 2 * pad; val left = s.exactCenterX() - wide / 2; val mid = Layout.Alignment.ALIGN_CENTER
        val student = who.takeIf { kind == Kind.CARD }; val side = base * 0.2f; val gap = base * 0.016f; val now = store.now().atZone(store.zone())
        val parts = when (kind) {
            Kind.CARD -> listOf(fit(title, strong, base * 0.075f, inner, 2, base * 0.2f, mid) to INFINITY, fit("Room ${student?.room}", normal, base * 0.045f, inner, 1, base, mid) to INK, null, fit(now.format(DAY), normal, base * 0.04f, inner, 1, base, mid) to INK, fit(detail, strong, base * 0.052f, inner, 1, base, mid) to (if (mark?.first == true) TEAL_INK else INFINITY))
            Kind.IDLE -> listOf(fit(title, strong, base * 0.045f, inner, 2, base, mid) to INK)
            Kind.CHECK -> listOf(fit(title, strong, base * 0.06f, inner, 2, base, mid) to INK)
            else -> listOfNotNull(fit(title, strong, base * 0.062f, inner, 2, base, mid) to (if (kind == Kind.SORRY) FIRE else INFINITY), if (detail.isEmpty()) null else fit(detail, normal, base * 0.042f, inner, 4, base, mid) to INK)
        }
        val body = parts.fold(0f) { t, p -> t + (if (p == null) gap * 2 else p.first.height + gap) } - gap + (if (student != null) side + gap else 0f)
        val goal = min(body + 2 * pad, s.height() - 2 * m); high = if (before == 0f) goal else before + (goal - before) * shown
        val r = RectF(left, s.bottom - m - high, left + wide, s.bottom - m); val round = base * 0.035f
        paint.style = Paint.Style.FILL; paint.color = if (kind == Kind.SORRY) FIRE_MIST else Color.WHITE; canvas.drawRoundRect(r, round, round, paint)
        canvas.save(); canvas.clipPath(Path().apply { addRoundRect(r, round, round, Path.Direction.CW) })
        if (kind == Kind.CHECK) { filled += (progress - filled) * 0.25f; paint.color = TEAL; canvas.drawRect(r.left, r.top, r.left + wide * filled, r.bottom, paint) }
        var y = r.bottom - goal + pad; val fade = (255 * shown).toInt()
        if (student != null) { picture(canvas, r.centerX() - side / 2, y, side); y += side + gap }
        for (p in parts) { if (p == null) { paint.color = INFINITY; canvas.drawRect(r.left + pad * 2, y + gap * 0.4f, r.right - pad * 2, y + gap * 0.4f + max(2f, base * 0.003f), paint); y += gap * 2; continue }; draw(canvas, p.first, left + pad, y, p.second, fade); y += p.first.height + gap }
        canvas.restore()
    }
    /** The face that was just scanned, with a tick that draws itself. */
    private fun picture(canvas: Canvas, x: Float, y: Float, side: Float) {
        val r = RectF(x, y, x + side, y + side); val round = side * 0.2f; val b = face
        paint.style = Paint.Style.FILL; paint.color = MIST
        if (b != null) paint.shader = BitmapShader(b, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply { setLocalMatrix(Matrix().apply { setScale(side / b.width, side / b.height); postTranslate(x, y) }) }
        canvas.drawRoundRect(r, round, round, paint); paint.shader = null
        paint.style = Paint.Style.STROKE; paint.strokeWidth = side * 0.035f; paint.color = INFINITY; canvas.drawRoundRect(r, round, round, paint)
        val d = side * 0.36f; val cx = r.right - d * 0.25f; val cy = r.bottom - d * 0.35f; paint.style = Paint.Style.FILL; paint.color = TEAL; canvas.drawCircle(cx, cy, d / 2, paint)
        val whole = PathMeasure(Path().apply { moveTo(cx - d * 0.22f, cy + d * 0.02f); lineTo(cx - d * 0.05f, cy + d * 0.18f); lineTo(cx + d * 0.24f, cy - d * 0.16f) }, false); val part = Path(); whole.getSegment(0f, whole.length * shown, part, true)
        paint.style = Paint.Style.STROKE; paint.strokeCap = Paint.Cap.ROUND; paint.strokeJoin = Paint.Join.ROUND; paint.strokeWidth = d * 0.13f; paint.color = INK; canvas.drawPath(part, paint); paint.style = Paint.Style.FILL
    }

    /** The text as large as it goes without breaking a word, in at most this many lines. */
    private fun fit(s: String, type: Typeface, largest: Float, wide: Float, lines: Int, high: Float, align: Layout.Alignment = Layout.Alignment.ALIGN_NORMAL): StaticLayout {
        text.typeface = type; text.letterSpacing = if (type == strong) -0.02f else 0f; text.textSize = largest; var out = lay(s, wide, align)
        while (text.textSize > 12f && (s.split(' ').maxOf { text.measureText(it) } > wide || out.lineCount > lines || out.height > high)) { text.textSize *= 0.94f; out = lay(s, wide, align) }
        return out
    }
    private fun lay(s: String, wide: Float, align: Layout.Alignment) = StaticLayout.Builder.obtain(s, 0, s.length, TextPaint(text), max(1, wide.toInt())).setAlignment(align).setIncludePad(false).setBreakStrategy(Layout.BREAK_STRATEGY_BALANCED).build()
    private fun draw(canvas: Canvas, l: StaticLayout, x: Float, y: Float, color: Int, alpha: Int = 255) { l.paint.color = color; l.paint.alpha = alpha; canvas.save(); canvas.translate(x, y); l.draw(canvas); canvas.restore() }

    /** White corners that follow the face. */
    private fun frame(canvas: Canvas, s: Rect) {
        val b = box ?: return; val p = 0.35f
        at.set(at.left + (b.left - at.left) * p, at.top + (b.top - at.top) * p, at.right + (b.right - at.right) * p, at.bottom + (b.bottom - at.bottom) * p)
        val r = min(at.width(), at.height()) * 0.16f; val l = r * 1.7f; paint.style = Paint.Style.STROKE; paint.strokeCap = Paint.Cap.ROUND; paint.strokeWidth = min(width, height) * 0.009f; paint.color = Color.WHITE
        canvas.save(); canvas.clipRect(s)
        for ((sx, sy) in arrayOf(1f to 1f, -1f to 1f, 1f to -1f, -1f to -1f)) { // each corner is a quarter circle with two short ends
            val x = if (sx > 0) at.left else at.right; val y = if (sy > 0) at.top else at.bottom
            corner.rewind(); corner.moveTo(x, y + sy * l); corner.lineTo(x, y + sy * r); corner.quadTo(x, y, x + sx * r, y); corner.lineTo(x + sx * l, y); canvas.drawPath(corner, paint)
        }
        canvas.restore()
    }
    private val corner = Path()

    // Staff open the menu by holding a finger on the screen. Nothing on it says so.
    private val hold = Runnable { performLongClick() }
    override fun performLongClick(): Boolean { onHold(); return true }
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) { MotionEvent.ACTION_DOWN -> postDelayed(hold, 3000); MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> removeCallbacks(hold) }
        return true
    }

    companion object {
        private const val LOGOS = 0.11f; private const val BAND = 0.1f
        /** Where the camera picture goes: everything under the header. */
        fun stage(w: Int, h: Int) = Rect(0, (min(w, h) * (if (w > h) LOGOS else LOGOS + BAND)).toInt(), w, h)
        private val DAY = DateTimeFormatter.ofPattern("EEEE, d MMMM", Locale.ENGLISH); private val HOUR = DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH)
        fun hour(t: LocalTime): String = t.format(HOUR).lowercase()
        // The same colours as the website.
        val INFINITY = Color.rgb(0, 69, 153); val TEAL = Color.rgb(96, 195, 173); val FIRE = Color.rgb(125, 58, 2); val INK = Color.rgb(11, 37, 69); val LINE = Color.rgb(213, 224, 238)
        val MIST = Color.rgb(242, 247, 253); val TEAL_INK = Color.rgb(15, 98, 80); val FIRE_MIST = Color.rgb(251, 238, 226)
    }
}
