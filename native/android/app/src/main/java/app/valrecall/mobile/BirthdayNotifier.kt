package app.valrecall.mobile

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

/**
 * Birthday notifications with the platform builder. Two channels: 生日提醒 for the daily notice and
 * the test, 卡点提醒 (high importance) for one wish notice per birthday. Each notice opens its own
 * destination in the app.
 */
class BirthdayNotifier(context: Context) : BirthdayNotices {
    private val context = context.applicationContext
    private val manager: NotificationManager? get() = context.getSystemService(NotificationManager::class.java)

    /** Idempotent: an existing channel keeps what the person set for it. */
    fun ensureChannels() {
        val manager = manager ?: return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_BIRTHDAYS, context.getString(R.string.birthday_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_WISH, context.getString(R.string.birthday_wish_channel), NotificationManager.IMPORTANCE_HIGH),
        )
    }

    /** A missing channel counts as on: it is created before anything is posted. */
    private fun channelOn(id: String): Boolean {
        val channel = manager?.getNotificationChannel(id) ?: return true
        return channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun facts(askedBefore: Boolean, showRationale: Boolean): BirthdayNotificationFacts {
        val granted = Build.VERSION.SDK_INT < 33 ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        val exact = Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager::class.java)?.canScheduleExactAlarms() == true
        val exempt = Build.VERSION.SDK_INT < 30 || context.packageManager.isAutoRevokeWhitelisted
        return BirthdayNotificationFacts(
            sdk = Build.VERSION.SDK_INT,
            notificationsEnabled = manager?.areNotificationsEnabled() == true,
            permissionGranted = granted,
            askedBefore = askedBefore,
            showRationale = showRationale,
            exactAlarmsAllowed = exact,
            birthdaysChannelOn = channelOn(CHANNEL_BIRTHDAYS),
            wishChannelOn = channelOn(CHANNEL_WISH),
            hibernationExempt = exempt,
        )
    }

    override fun canNotify(): BirthdayNotifyFlags {
        ensureChannels()
        // Whether the dialog was shown does not change whether a notice can be posted.
        return BirthdayNotificationPolicy.flags(facts(askedBefore = true, showRationale = false))
    }

    override fun postMilestone(notice: BirthdayMilestoneNotice) =
        post(null, MILESTONE_ID, CHANNEL_BIRTHDAYS, notice.message, notice.birthdayIds.singleOrNull())

    override fun postWish(notice: BirthdayWishNotice) =
        post(notice.birthdayId, WISH_ID, CHANNEL_WISH, notice.message, notice.birthdayId)

    /** False when the permission or the 生日提醒 channel is off; nothing is posted then. */
    fun postTest(message: String): Boolean {
        if (!canNotify().daily) return false
        post(null, TEST_ID, CHANNEL_BIRTHDAYS, message, null)
        return true
    }

    override fun cancelAll() {
        val manager = manager ?: return
        manager.activeNotifications.filter { it.id in OWN_IDS }.forEach { manager.cancel(it.tag, it.id) }
    }

    private fun post(tag: String?, id: Int, channel: String, message: String, birthdayId: String?) {
        val manager = checkNotNull(manager) { "通知不可用。" }
        ensureChannels()
        val notification = Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(BirthdayRules.REMINDER_TITLE)
            .setContentText(message)
            .setStyle(Notification.BigTextStyle().bigText(message))
            .setCategory(Notification.CATEGORY_REMINDER)
            .setShowWhen(true)
            .setAutoCancel(true)
            .setContentIntent(destination(birthdayId))
            .build()
        manager.notify(tag, id, notification)
    }

    /** Immutable and one per target: the data URI differs for the list and for each birthday. */
    private fun destination(birthdayId: String?): PendingIntent {
        val identity = Uri.Builder().scheme("valrecall-birthday").authority("open").apply {
            if (birthdayId == null) appendPath("list") else appendPath("birthday").appendPath(birthdayId)
        }.build()
        val intent = Intent(context, MainActivity::class.java).apply {
            action = WidgetNavigation.ACTION
            data = identity
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(WidgetNavigation.EXTRA, BirthdayTarget(birthdayId).json().toString())
        }
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    companion object {
        const val CHANNEL_BIRTHDAYS = "birthdays"
        const val CHANNEL_WISH = "birthday-wish"
        /** The daily notice has one fixed id; each wish uses its birthday id as the tag. */
        private const val MILESTONE_ID = 4101
        private const val WISH_ID = 4102
        private const val TEST_ID = 4103
        private val OWN_IDS = setOf(MILESTONE_ID, WISH_ID, TEST_ID)
    }
}
