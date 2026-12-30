package attendance.stanza.tablet

import android.content.Context
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import java.util.Locale

/** Says the name aloud. Without a voice on the tablet it is a short tone instead. */
class Voice(private val context: Context, private val store: Store) : TextToSpeech.OnInitListener {
    private val audio = context.getSystemService(AudioManager::class.java)
    private var ready = false; private val later = Handler(Looper.getMainLooper())
    private val speech = TextToSpeech(context, this)
    /** 0 to 10. The keys on the side of the tablet do nothing, so nobody can turn it off in passing. */
    var volume: Int
        get() = store["volume"]?.toInt() ?: 8
        set(v) { store["volume"] = "${v.coerceIn(0, 10)}"; apply() }

    override fun onInit(status: Int) {
        ready = status == TextToSpeech.SUCCESS
        if (ready) for (l in listOf(Locale("en", "IN"), Locale.getDefault(), Locale.US)) if (speech.setLanguage(l) >= TextToSpeech.LANG_AVAILABLE) break
        apply()
    }
    private fun apply() = audio.setStreamVolume(AudioManager.STREAM_MUSIC, audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC) * volume / 10, 0)
    /** Android stops the voice when memory is short. It is back within a second or two, so try again before settling for the tone. */
    fun say(name: String, tries: Int = 4) {
        apply(); if (ready && speech.speak(name, TextToSpeech.QUEUE_FLUSH, null, "name") == TextToSpeech.SUCCESS) return
        if (ready && tries > 0) later.postDelayed({ say(name, tries - 1) }, 500) else tone(ToneGenerator.TONE_PROP_ACK)
    }
    fun no() { apply(); tone(ToneGenerator.TONE_PROP_NACK) }
    private fun tone(kind: Int) = Thread { val t = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 80) }.getOrNull() ?: return@Thread; t.startTone(kind, 300); Thread.sleep(400); t.release() }.start()
    fun close() { later.removeCallbacksAndMessages(null); speech.shutdown() }
}
