package attendance.stanza.tablet

import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Tells the computer who was marked and learns who is registered. Both ends hold the key from the pairing code and
 * encrypt everything with it, so nobody else on the Wi-Fi can read or change anything. The other end is tablet.js.
 */
class Link(private val store: Store, private val about: () -> JSONObject, private val onChange: () -> Unit) : Thread("link") {
    class Code(val hosts: List<String>, val port: Int, val id: ByteArray, val key: ByteArray)

    private val bell = Object(); private var rung = false; private var searched = 0L
    @Volatile private var running = true
    /** Asks for a talk with the computer right now. */
    fun ring() = synchronized(bell) { rung = true; bell.notifyAll() }
    fun finish() { running = false; interrupt() }
    /** One more talk before this tablet leaves. It waits for the answer. */
    fun last() { try { val code = store["code"]?.let(::parse) ?: return; while (talk(code)) Unit } catch (e: Exception) { Log.i("Stanza", "left without telling: ${e.message}") } }

    override fun run() {
        while (running) try {
            var more = true
            while (more) more = try { val code = store["code"]?.let(::parse); code != null && talk(code) } catch (e: IOException) { Log.i("Stanza", "computer not reached: ${e.message}"); false } catch (e: java.security.GeneralSecurityException) { Log.w("Stanza", "answer not readable", e); false } catch (e: org.json.JSONException) { Log.w("Stanza", "answer not understood", e); false }
            synchronized(bell) { if (!rung) bell.wait(EVERY); rung = false }
        } catch (e: InterruptedException) { return }
    }

    /** One round. True if there is more to tell. */
    private fun talk(code: Code): Boolean {
        val told = store.waiting(); val nonce = hex(ByteArray(16).also(SecureRandom()::nextBytes))
        val ask = JSONObject().put("ask", nonce).put("list", store["list"] ?: "").put("told", JSONArray(told.map { it.second })).put("about", about()).toString().toByteArray()
        val (host, answer) = reach(code, ask)
        if (answer.getString("ask") != nonce) throw IOException("an old answer") // someone may have recorded it earlier
        if (answer.optBoolean("removed")) { store.forget(); onChange(); return false }
        val news = store["host"] == null || answer.has("students")
        store["host"] = host; store["company"] = answer.optString("company")
        store.take(answer, told.map { it.first })
        if (news) onChange()
        return told.size >= 100
    }

    private fun reach(code: Code, ask: ByteArray): Pair<String, JSONObject> {
        var problem = IOException("no address")
        for (host in (listOfNotNull(store["host"]) + code.hosts).distinct()) try { return host to exchange(host, code, ask) } catch (e: IOException) { problem = e }
        // The computer may have a new address. Look for it on this network, but not all the time.
        if (System.nanoTime() - searched < 60_000_000_000 && searched != 0L) throw problem
        searched = System.nanoTime()
        for (host in neighbours(code.port)) try { return host to exchange(host, code, ask) } catch (e: Exception) { problem = e as? IOException ?: IOException(e) }
        throw problem
    }

    /** The devices on this network that answer on our port. */
    private fun neighbours(port: Int): List<String> {
        val own = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }.flatMap { it.inetAddresses.toList() }.filterIsInstance<Inet4Address>().map { it.hostAddress!! }
        val pool = Executors.newFixedThreadPool(32)
        try {
            return pool.invokeAll(own.flatMap { a -> (1..254).map { "${a.substringBeforeLast('.')}.$it" } - a }.distinct().map { host -> Callable { host.takeIf { runCatching { Socket().use { it.connect(InetSocketAddress(host, port), 400) } }.isSuccess } } }).mapNotNull { it.get() }
        } finally { pool.shutdown() }
    }

    /** Both ways: the length, 12 random bytes and the encrypted text. The way there starts with the tablet's id. */
    private fun exchange(host: String, code: Code, ask: ByteArray): JSONObject = Socket().use { socket ->
        socket.connect(InetSocketAddress(host, code.port), 3000); socket.soTimeout = 15_000
        val key = SecretKeySpec(code.key, "AES"); val start = ByteArray(12).also(SecureRandom()::nextBytes)
        fun cipher(mode: Int, iv: ByteArray, way: String) = Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, key, GCMParameterSpec(128, iv)); updateAAD(code.id); updateAAD(way.toByteArray()) }
        val sealed = cipher(Cipher.ENCRYPT_MODE, start, "ask").doFinal(ask)
        DataOutputStream(socket.getOutputStream().buffered()).apply { write(code.id); writeInt(12 + sealed.size); write(start); write(sealed); flush() }
        val from = DataInputStream(socket.getInputStream().buffered()); val size = from.readInt()
        if (size !in 28..20_000_000) throw IOException("not our computer")
        val answer = ByteArray(size).also(from::readFully)
        JSONObject(String(cipher(Cipher.DECRYPT_MODE, answer.copyOf(12), "answer").doFinal(answer, 12, size - 12)))
    }

    companion object {
        private const val EVERY = 15_000L
        fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
        /** The pairing code: stanza1 <addresses> <port> <id> <key>. Null for any other text. */
        fun parse(text: String): Code? {
            val p = text.trim().split(' '); if (p.size != 5 || p[0] != "stanza1") return null
            val bytes = { s: String -> Base64.decode(s, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP) }
            return runCatching { Code(p[1].split(','), p[2].toInt(), bytes(p[3]), bytes(p[4])) }.getOrNull()?.takeIf { it.id.size == 8 && it.key.size == 32 }
        }
    }
}
