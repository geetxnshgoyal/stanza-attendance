package attendance.stanza.tablet

import android.Manifest
import android.app.Activity
import android.app.Service
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DeviceAdminService
import android.app.admin.DevicePolicyManager
import android.app.admin.SystemUpdatePolicy
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ServiceConnection
import android.os.Binder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.UserManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import java.security.MessageDigest
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import kotlin.math.min

/** Android gives the rights to this name when the tablet is set up by cable: dpm set-device-owner attendance.stanza.tablet/.Owner */
class Owner : DeviceAdminReceiver()

/** The one way to open the screen. Android keeps home screens apart from other screens, so with two ways it would be open twice. */
fun screen(context: Context): Intent = (if (Lock(context).full) Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(context.packageName) else Intent(context, MainActivity::class.java)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
/** The icon among the tablet's other apps. */
class Open : Activity() {
    override fun onCreate(state: Bundle?) { super.onCreate(state); startActivity(screen(this)); finish() }
}

/** After an update, and after switching on, Android may show its own home screen first. */
class Start : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { if (Lock(context).full) context.startActivity(screen(context)) }
}

/**
 * Starts the app again at once if it stops, because Android would show whatever was open before it. It has a process of
 * its own, which Android keeps running for the owner of the device, and the app and the guard bring each other back.
 */
class Guard : DeviceAdminService() {
    private val app = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, sign: IBinder) = Unit
        override fun onServiceDisconnected(name: ComponentName) = toFront(this@Guard)
        override fun onBindingDied(name: ComponentName) { unbindService(this); watch(); toFront(this@Guard) }
    }
    override fun onCreate() { super.onCreate(); watch() }
    override fun onDestroy() { unbindService(app); super.onDestroy() }
    private fun watch() { bindService(Intent(this, Pulse::class.java), app, BIND_AUTO_CREATE) }
}
/** The app's sign of life for its guard. It also looks every few seconds whether the app is really in front. */
class Pulse : Service() {
    private val hand = Handler(Looper.getMainLooper())
    private val look = object : Runnable { override fun run() { if (!MainActivity.front && !MainActivity.away) toFront(this@Pulse); hand.postDelayed(this, 5000) } }
    override fun onCreate() { super.onCreate(); hand.postDelayed(look, 1500) }
    override fun onDestroy() { hand.removeCallbacks(look); super.onDestroy() }
    override fun onBind(intent: Intent): IBinder = Binder()
}
/** Unless someone with the password has closed the app. */
private fun toFront(context: Context) { if (Lock(context).full && Store(context).use { it["closed"] } == null) context.startActivity(screen(context)) }

/**
 * Keeps people in this app and the app on the tablet. Android allows that only to the owner of the device, which the
 * setup by cable makes this app. Without it, Android's screen pinning is all there is, and that can be left.
 */
class Lock(private val context: Context) {
    private val manager = context.getSystemService(DevicePolicyManager::class.java); private val me = ComponentName(context, Owner::class.java)
    val full get() = manager.isDeviceOwnerApp(context.packageName)
    private val home = IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_HOME); addCategory(Intent.CATEGORY_DEFAULT) }
    /** The home screens that came with the tablet. */
    val others get() = context.packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0).map { ComponentName(it.activityInfo.packageName, it.activityInfo.name) }.filter { it.packageName != context.packageName && it.packageName != "com.android.settings" }

    fun shut() {
        if (!full) return
        manager.setLockTaskPackages(me, arrayOf(context.packageName))
        if (Build.VERSION.SDK_INT >= 28) manager.setLockTaskFeatures(me, DevicePolicyManager.LOCK_TASK_FEATURE_NONE) // no home, no recent apps, no messages, no power menu
        manager.setUninstallBlocked(me, context.packageName, true)
        for (r in FORBIDDEN) manager.addUserRestriction(me, r)
        manager.setPermissionGrantState(me, context.packageName, Manifest.permission.CAMERA, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
        // Home and switching the tablet on both lead here.
        for (o in others) manager.clearPackagePersistentPreferredActivities(me, o.packageName)
        manager.addPersistentPreferredActivity(me, home, ComponentName(context, MainActivity::class.java))
        attempt("lock screen") { manager.setKeyguardDisabled(me, true) }
        attempt("stay on") { manager.setGlobalSetting(me, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, "7") }
        attempt("clock") { if (Build.VERSION.SDK_INT >= 30) manager.setAutoTimeEnabled(me, true) else @Suppress("DEPRECATION") manager.setAutoTimeRequired(me, true) }
        attempt("updates") { manager.setSystemUpdatePolicy(me, SystemUpdatePolicy.createWindowedInstallPolicy(2 * 60, 4 * 60)) } // at night, not while people scan
    }

    /** For someone who knows the password: the tablet can be used like any other until this app is started again. */
    fun open(forGood: Boolean = false) {
        if (!full) return
        manager.clearPackagePersistentPreferredActivities(me, context.packageName)
        if (!forGood) others.firstOrNull()?.let { manager.addPersistentPreferredActivity(me, home, it) } // or Home would lead back into this app
        for (r in FORBIDDEN) manager.clearUserRestriction(me, r)
        manager.setUninstallBlocked(me, context.packageName, false)
        attempt("lock screen") { manager.setKeyguardDisabled(me, false) }
    }
    /** Android's own settings may be opened for as long as this is on. */
    fun allowSettings(on: Boolean) { if (full) manager.setLockTaskPackages(me, if (on) arrayOf(context.packageName, "com.android.settings") else arrayOf(context.packageName)) }
    /** Gives the rights back, so that the app can be removed. */
    fun giveUp() { if (!full) return; open(true); @Suppress("DEPRECATION") manager.clearDeviceOwnerApp(context.packageName) }

    private fun attempt(what: String, work: () -> Unit) = try { work() } catch (e: RuntimeException) { Log.w("Stanza", "$what could not be set", e) } // some makers leave these out

    private companion object {
        val FORBIDDEN = listOfNotNull(
            UserManager.DISALLOW_FACTORY_RESET, UserManager.DISALLOW_SAFE_BOOT, UserManager.DISALLOW_ADD_USER, UserManager.DISALLOW_APPS_CONTROL, UserManager.DISALLOW_UNINSTALL_APPS,
            UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES, UserManager.DISALLOW_USB_FILE_TRANSFER, UserManager.DISALLOW_MOUNT_PHYSICAL_MEDIA,
            if (Build.VERSION.SDK_INT >= 28) UserManager.DISALLOW_SYSTEM_ERROR_DIALOGS else null,
        )
    }
}

/** The tablet password. It is set in Admin on the computer; here is only its fingerprint. Wrong tries make the next one wait. */
class Password(private val store: Store) {
    val exists get() = store["password"] != null
    /** Seconds until the next try, 0 when it may be now. */
    fun wait(): Long = (((store["again"]?.toLong() ?: 0) - System.currentTimeMillis()).coerceIn(0, LONGEST) + 999) / 1000
    fun right(typed: String): Boolean {
        val (rounds, salt, want) = (store["password"] ?: return false).split(':')
        val got = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec(typed.toCharArray(), Base64.decode(salt, 0), rounds.toInt(), 256)).encoded
        val ok = MessageDigest.isEqual(got, Base64.decode(want, 0)); val wrong = if (ok) 0 else (store["wrong"]?.toInt() ?: 0) + 1
        store["wrong"] = "$wrong"
        if (wrong >= 5) store["again"] = "${System.currentTimeMillis() + min(LONGEST, 30_000L shl min(10, wrong - 5))}" // half a minute, then twice as long each time
        return ok
    }
    private companion object { const val LONGEST = 3_600_000L }
}
