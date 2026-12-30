package attendance.stanza.tablet

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.min
import kotlin.math.roundToInt

/** For staff: the bypass code first, and behind it what can be done with the tablet. Closes by itself after a minute. */
@SuppressLint("ViewConstructor", "SetTextI18n")
class Menu(context: Context, private val password: Password, private val voice: Voice, private val status: () -> List<String>, private val onClose: () -> Unit, private val actions: Actions, private val first: Boolean = false) : FrameLayout(context) {
    interface Actions { fun scanner(); fun website(); fun wifi(); fun reconnect(); fun leave(); fun remove() }
    private val unit = resources.displayMetrics.density; private fun dp(v: Int) = (v * unit).roundToInt()
    private val closing = Runnable { onClose() }

    init { setBackgroundColor(-1); isClickable = true; if (first) welcome() else if (password.exists) ask() else list() }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); later() }
    override fun onDetachedFromWindow() { removeCallbacks(closing); super.onDetachedFromWindow() }
    override fun dispatchTouchEvent(e: MotionEvent): Boolean { later(); return super.dispatchTouchEvent(e) }
    private fun later() { removeCallbacks(closing); if (!first) postDelayed(closing, 60_000) }

    private fun column(wide: Int, build: LinearLayout.() -> Unit) {
        removeAllViews(); val c = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(24), dp(24), dp(24), dp(24)); build() }
        addView(ScrollView(context).apply { isFillViewport = true; addView(FrameLayout(context).apply { addView(c, LayoutParams(min(dp(wide), this@Menu.resources.displayMetrics.widthPixels), WRAP, Gravity.CENTER)) }, LayoutParams(FILL, FILL)) }, LayoutParams(FILL, FILL))
    }
    private fun LinearLayout.line(s: String, size: Float, bold: Boolean = false, below: Int = 8) = TextView(context).apply { text = s; textSize = size; setTextColor(Screen.INK); if (bold) typeface = Typeface.DEFAULT_BOLD; setPadding(0, 0, 0, dp(below)) }.also(::addView)
    private fun button(s: String, ground: Int, size: Float = 20f, press: () -> Unit) = Button(context).apply {
        text = s; textSize = size; isAllCaps = false; setTextColor(Screen.INK); stateListAnimator = null; minHeight = dp(60); typeface = Typeface.DEFAULT_BOLD
        background = RippleDrawable(ColorStateList.valueOf(0x30004599), GradientDrawable().apply { setColor(ground); cornerRadius = 16 * unit }, null); setOnClickListener { press() }
    }

    /** A tablet that belongs to no hostel yet: what is it for? */
    private fun welcome() = column(460) {
        line("Hostel attendance", 30f, true, 4); line("What is this device for?", 19f, below = 20)
        addView(button("Scanning tablet", Screen.TEAL, 22f) { actions.scanner() }, spaced()); line("Stands in a hostel and marks attendance by face.", 16f, below = 16)
        addView(button("Admin or warden sign-in", Screen.MIST, 22f) { actions.website() }, spaced()); line("Opens the website, where you see who is marked.", 16f)
    }

    private fun ask() = column(380) {
        line("Bypass code", 26f, true, 4); val says = line("", 17f, below = 4); val dots = line("", 40f, true, 12); var typed = ""
        fun show() { dots.text = "•".repeat(typed.length).ifEmpty { " " } }
        fun check() {
            val wait = password.wait(); if (wait > 0) { typed = ""; show(); says.text = "Too many wrong tries. Wait $wait seconds."; return }
            val t = typed; typed = ""; says.text = "Checking"; Thread { val ok = password.right(t); post { if (ok) list() else { show(); says.text = "Wrong code" } } }.start()
        }
        show()
        for (row in listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf("Delete", "0", "OK"))) addView(LinearLayout(context).apply {
            isBaselineAligned = false; for (key in row) addView(button(key, if (key == "OK") Screen.TEAL else Screen.MIST, if (key.length > 1) 18f else 28f) { when (key) { "Delete" -> typed = typed.dropLast(1); "OK" -> if (typed.isNotEmpty()) check(); else -> if (typed.length < 12) { typed += key; says.text = "" } }; show() }, LinearLayout.LayoutParams(0, dp(72), 1f).apply { setMargins(dp(5), dp(5), dp(5), dp(5)) })
        })
        addView(button("Back", -1) { onClose() }, spaced())
    }

    private fun list(): Unit = column(520) {
        line("Tablet", 30f, true); for (s in status()) line(s, 17f, below = 4)
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(16), 0, dp(8)); val level = TextView(context).apply { textSize = 20f; setTextColor(Screen.INK) }; fun show() { level.text = "Voice volume ${voice.volume} of 10" }; show(); addView(level, LinearLayout.LayoutParams(0, WRAP, 1f))
            for ((s, by, says) in listOf(Triple("−", -1, "Quieter"), Triple("+", 1, "Louder"))) addView(button(s, Screen.MIST, 26f) { voice.volume += by; show(); voice.say("Attendance") }.apply { contentDescription = says }, LinearLayout.LayoutParams(dp(72), dp(60)).apply { marginStart = dp(8) })
        })
        addView(button("Wi-Fi", Screen.MIST) { actions.wifi() }, spaced())
        addView(button("Connect to another hostel", Screen.MIST) { sure("Connect to another hostel?", "The tablet forgets the students and shows how to connect again.", "Forget and connect") { actions.reconnect() } }, spaced())
        addView(button("Close the app", Screen.MIST) { sure("Close the app?", "Nobody can scan until the app is opened again or the tablet is restarted. Either one locks it again.", "Close the app") { actions.leave() } }, spaced())
        addView(button("Remove the app", Screen.MIST) { sure("Remove the app from this tablet?", "Attendance stays on the website. Marks that were not sent yet are lost.", "Remove the app") { actions.remove() } }, spaced())
        addView(button("Back to scanning", Screen.TEAL) { onClose() }, spaced(20))
    }
    private fun sure(title: String, detail: String, yes: String, go: () -> Unit) = column(520) { line(title, 28f, true); line(detail, 18f, below = 16); addView(button(yes, Screen.FIRE_MIST) { go() }, spaced()); addView(button("Back", Screen.MIST) { list() }, spaced()) }
    private fun spaced(top: Int = 10) = LinearLayout.LayoutParams(FILL, WRAP).apply { topMargin = dp(top) }

    private companion object { const val FILL = LayoutParams.MATCH_PARENT; const val WRAP = LayoutParams.WRAP_CONTENT }
}
