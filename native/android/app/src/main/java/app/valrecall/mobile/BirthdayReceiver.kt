package app.valrecall.mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import java.time.ZonedDateTime
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * Wakes for the two birthday alarms, a restart, an app update, a clock or time zone change, and
 * exact alarms being allowed again. Enabled only while reminders run, so a switched-off feature is
 * never started at boot. Each broadcast runs one evaluation off the main thread.
 */
class BirthdayReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val trigger = BirthdayTrigger.forAction(intent.action) ?: return
        val app = context.applicationContext
        val pending = goAsync()
        try {
            worker.execute {
                try {
                    BirthdayPlatform.scheduler(app).evaluateAndSchedule(trigger)
                } catch (_: Exception) {
                    // The scheduler sets its own wakes; nothing more can be done here.
                } finally {
                    pending.finish()
                }
            }
        } catch (_: RejectedExecutionException) {
            pending.finish()
        }
    }

    companion object {
        private val worker: ExecutorService = Executors.newSingleThreadExecutor()
    }
}

/** RTC_WAKEUP one-shot alarms with explicit intents to the receiver. No repeating alarm. */
class BirthdayAlarmClock(context: Context) : BirthdayAlarms {
    private val context = context.applicationContext
    private val manager: AlarmManager? get() = context.getSystemService(AlarmManager::class.java)

    private fun operation(action: String, requestCode: Int): PendingIntent = PendingIntent.getBroadcast(
        context, requestCode,
        Intent(context, BirthdayReceiver::class.java).setAction(action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    override fun setWish(atMillis: Long) {
        val alarms = manager ?: return
        val operation = operation(BirthdayTrigger.ACTION_WISH, WISH_REQUEST)
        if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
            try {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, operation)
                return
            } catch (_: SecurityException) {
                // Exact alarms were taken away meanwhile; the inexact one below still comes.
            }
        }
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, operation)
    }

    override fun setDaily(atMillis: Long) {
        val alarms = manager ?: return
        val operation = operation(BirthdayTrigger.ACTION_DAILY, DAILY_REQUEST)
        // Before Android 12 an inexact alarm has no cap and can arrive hours late, while exact
        // alarms need no permission there. From 12 on the inexact one comes within an hour.
        if (Build.VERSION.SDK_INT < 31) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, operation)
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, operation)
    }

    override fun cancelWish() {
        manager?.cancel(operation(BirthdayTrigger.ACTION_WISH, WISH_REQUEST))
    }

    override fun cancelDaily() {
        manager?.cancel(operation(BirthdayTrigger.ACTION_DAILY, DAILY_REQUEST))
    }

    companion object {
        private const val DAILY_REQUEST = 1
        private const val WISH_REQUEST = 2
    }
}

/** The receiver's enabled state and the home-screen widget. */
class BirthdayComponents(context: Context) : BirthdayDevice {
    private val context = context.applicationContext

    override fun setReceiverEnabled(enabled: Boolean) {
        val component = ComponentName(context, BirthdayReceiver::class.java)
        val packages = context.packageManager
        // The manifest default is disabled, so only an explicit "enabled" counts as on.
        val on = packages.getComponentEnabledSetting(component) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        if (on == enabled) return
        packages.setComponentEnabledSetting(
            component,
            if (enabled) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP,
        )
    }

    override fun refreshWidget() = TodoWidgetProvider.refresh(context)
}

object BirthdayPlatform {
    fun scheduler(context: Context): BirthdayScheduler {
        val app = context.applicationContext
        return BirthdayScheduler(
            { ZonedDateTime.now() },
            BirthdayStore(app),
            BirthdayAlarmClock(app),
            BirthdayNotifier(app),
            BirthdayComponents(app),
        )
    }
}
