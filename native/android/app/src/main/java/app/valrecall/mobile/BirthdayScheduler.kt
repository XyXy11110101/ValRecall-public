package app.valrecall.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.io.FileNotFoundException
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * What started an evaluation. Only the daily wake is housekeeping. RESTART is the phone starting
 * up, which clears every alarm; SYSTEM_CHANGE is an update, a clock or time zone change, or exact
 * alarms allowed again, which keep them.
 */
enum class BirthdayTrigger {
    DAILY_WAKE, WISH_WAKE, RESTART, SYSTEM_CHANGE, APP_START, PUBLISH, PERMISSION_GRANT;

    /** No daily wake is left after this start: it just fired, or the restart cleared it. */
    val leavesNoDailyWake: Boolean get() = this == DAILY_WAKE || this == RESTART

    companion object {
        /** The daily wake: the daily time, or 00:01 to tidy up. */
        const val ACTION_DAILY = "app.valrecall.mobile.BIRTHDAY_DAILY"
        /** The wish wake: the next ticked birthday's moment before midnight. */
        const val ACTION_WISH = "app.valrecall.mobile.BIRTHDAY_WISH"
        const val ACTION_BOOT = "android.intent.action.BOOT_COMPLETED"
        /** A restart, an update, a clock or time zone change, or exact alarms allowed again. */
        val SYSTEM_ACTIONS = setOf(
            ACTION_BOOT,
            "android.intent.action.MY_PACKAGE_REPLACED",
            "android.intent.action.TIME_SET",
            "android.intent.action.TIMEZONE_CHANGED",
            "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED",
        )

        fun forAction(action: String?): BirthdayTrigger? = when {
            action == null -> null
            action == ACTION_DAILY -> DAILY_WAKE
            action == ACTION_WISH -> WISH_WAKE
            action == ACTION_BOOT -> RESTART
            action in SYSTEM_ACTIONS -> SYSTEM_CHANGE
            else -> null
        }
    }
}

/** The accepted rules on the device: never published, unreadable, or found. */
sealed interface StoredRules {
    object Missing : StoredRules
    object Unreadable : StoredRules
    data class Found(val rules: BirthdayReminderRules) : StoredRules
}

/** The reminder state on the device: none yet, unreadable, or found. */
sealed interface StoredState {
    object Missing : StoredState
    object Unreadable : StoredState
    data class Found(val state: BirthdayReminderState) : StoredState
}

fun interface BirthdayClock {
    fun now(): ZonedDateTime
}

interface BirthdayFiles {
    fun readRules(): StoredRules
    fun readState(): StoredState
    fun writeState(state: BirthdayReminderState)
}

interface BirthdayAlarms {
    /** Exact when the system allows it, otherwise inexact. */
    fun setWish(atMillis: Long)
    /** Exact before Android 12 (no permission needed there), inexact from 12 on. */
    fun setDaily(atMillis: Long)
    fun cancelWish()
    fun cancelDaily()
}

interface BirthdayNotices {
    /** Permission and channel per part: a part that cannot be shown does not run. */
    fun canNotify(): BirthdayNotifyFlags
    fun postMilestone(notice: BirthdayMilestoneNotice)
    fun postWish(notice: BirthdayWishNotice)
    /** Removes every shown notification this feature posted. */
    fun cancelAll()
}

interface BirthdayDevice {
    /** The receiver for alarms, restarts and clock changes runs only while reminders are on. */
    fun setReceiverEnabled(enabled: Boolean)
    fun refreshWidget()
}

enum class BirthdayRun { OFF, RULES_UNREADABLE, EVALUATED }

/** One small file. `read` returns null when the file does not exist and throws when it cannot be read. */
interface BirthdayBlob {
    fun read(): String?
    fun write(text: String)
}

/**
 * Runs `open` for BirthdayBlob.read. Every failed open is a FileNotFoundException, also when the
 * file is there but cannot be opened (out of file handles, a storage error), so null comes back
 * only when `exists` says the file is really missing; otherwise the error is thrown.
 */
inline fun <T> readUnlessMissing(exists: () -> Boolean, open: () -> T): T? = try {
    open()
} catch (error: FileNotFoundException) {
    if (exists()) throw error
    null
}

data class BirthdayPublishResult(val stored: Boolean, val rules: BirthdayReminderRules, val dropped: List<String>) {
    fun json(): JSONObject = JSONObject().put("stored", stored).put("dropped", JSONArray(dropped))
}

/**
 * The rules and state files. A publish is ordered like the widget cache: a sequence that is not
 * newer than the last one stored in this page session writes nothing and answers stored = false.
 * A file that cannot be read is reported as unreadable, never as having no birthdays. Not thread
 * safe; the caller holds one lock for all of it.
 */
class BirthdayFileStore(
    private val rulesFile: BirthdayBlob,
    private val stateFile: BirthdayBlob,
    private val order: WidgetWriteOrder,
) : BirthdayFiles {
    fun begin(session: String) = order.begin(session)
    fun end(session: String) = order.end(session)

    /** The payload passed BirthdayPolicy.validatePublish; rows are checked here. */
    fun publish(session: String, payload: JSONObject): BirthdayPublishResult {
        val publish = BirthdayPolicy.readPublish(payload)
        if (!order.current(session, publish.sequence)) return BirthdayPublishResult(false, publish.rules, publish.dropped)
        rulesFile.write(BirthdayPolicy.publishJson(publish).toString())
        order.committed(session, publish.sequence)
        return BirthdayPublishResult(true, publish.rules, publish.dropped)
    }

    override fun readRules(): StoredRules {
        val text = (try { rulesFile.read() } catch (_: Exception) { return StoredRules.Unreadable }) ?: return StoredRules.Missing
        return try {
            StoredRules.Found(BirthdayPolicy.readPublish(JSONObject(text)).rules)
        } catch (_: Exception) {
            StoredRules.Unreadable
        }
    }

    override fun readState(): StoredState {
        val text = (try { stateFile.read() } catch (_: Exception) { return StoredState.Unreadable }) ?: return StoredState.Missing
        return try {
            StoredState.Found(BirthdayRules.normalizeState(JSONObject(text)))
        } catch (_: Exception) {
            StoredState.Unreadable
        }
    }

    override fun writeState(state: BirthdayReminderState) {
        stateFile.write(BirthdayRules.stateJson(state).toString())
    }
}

/** What the system says about notifications, read by the Android adapter. */
data class BirthdayNotificationFacts(
    val sdk: Int,
    /** NotificationManager.areNotificationsEnabled(). */
    val notificationsEnabled: Boolean,
    /** POST_NOTIFICATIONS is granted; always true below API 33. */
    val permissionGranted: Boolean,
    /** The app showed the permission dialog before. */
    val askedBefore: Boolean,
    /** shouldShowRequestPermissionRationale, so the dialog can still appear. */
    val showRationale: Boolean,
    /** canScheduleExactAlarms(); not asked below API 31. */
    val exactAlarmsAllowed: Boolean,
    /** The channel exists with an importance other than none, or does not exist yet. */
    val birthdaysChannelOn: Boolean,
    val wishChannelOn: Boolean,
    /** isAutoRevokeWhitelisted(): the person turned off "pause app activity if unused". */
    val hibernationExempt: Boolean,
)

/** The bridge's 'notifications.status' answer, decided from the facts. */
object BirthdayNotificationPolicy {
    /**
     * 'granted' when notifications can be posted. 'default' when the system dialog can still
     * appear (API 33+, not granted, and never asked or a rationale is due), so 开启通知 helps.
     * 'denied' when only system settings can fix it.
     */
    fun permission(facts: BirthdayNotificationFacts): String {
        val canPost = facts.notificationsEnabled && (facts.sdk < 33 || facts.permissionGranted)
        return when {
            canPost -> "granted"
            facts.sdk < 33 -> "denied"
            // Granted with notifications turned off: the dialog would not appear.
            facts.permissionGranted -> "denied"
            !facts.askedBefore || facts.showRationale -> "default"
            else -> "denied"
        }
    }

    fun dialogCanAppear(facts: BirthdayNotificationFacts): Boolean = facts.sdk >= 33 && permission(facts) == "default"

    /**
     * Whether a dialog result is an answer to remember as "asked": a grant, or a refusal, after
     * which a rationale is due. A dialog closed with Back is neither; the dialog can still appear,
     * so the status stays 'default' and 开启通知 stays.
     */
    fun dialogAnswered(granted: Boolean, showRationale: Boolean): Boolean = granted || showRationale

    fun flags(facts: BirthdayNotificationFacts): BirthdayNotifyFlags {
        val allowed = permission(facts) == "granted"
        return BirthdayNotifyFlags(daily = allowed && facts.birthdaysChannelOn, wish = allowed && facts.wishChannelOn)
    }

    fun exact(facts: BirthdayNotificationFacts): Boolean = facts.sdk < 31 || facts.exactAlarmsAllowed

    /** Android 12+ hibernates an app unused for a few months, which stops the reminders. */
    fun hibernation(facts: BirthdayNotificationFacts): Boolean = facts.sdk >= 31 && !facts.hibernationExempt

    fun status(facts: BirthdayNotificationFacts): JSONObject = JSONObject()
        .put("permission", permission(facts))
        .put("exact", exact(facts))
        .put("channels", JSONObject().put("birthdays", facts.birthdaysChannelOn).put("wish", facts.wishChannelOn))
        .put("hibernation", hibernation(facts))
}

/** Time and state helpers around BirthdayRules, with no Android types. */
object BirthdaySchedule {
    /** After a failed run the daily wake comes back at this minute of the next day. */
    const val FALLBACK_DAILY_MINUTE = 1
    /** A wake that has already passed is set this far ahead instead. */
    const val LATE_WAKE_DELAY_MILLIS = 60_000L
    const val NO_BIRTHDAYS_MESSAGE = "还没有添加生日。"

    /**
     * Reminders run while the switch is on, also with no birthdays yet, as on the desktop: the
     * daily check still counts today as checked, so a birthday added later today waits for the
     * next daily time.
     */
    fun active(rules: BirthdayReminderRules): Boolean = rules.enabled

    private fun dateKey(date: LocalDate): String =
        "${date.year.toString().padStart(4, '0')}-${date.monthValue.toString().padStart(2, '0')}-" +
            date.dayOfMonth.toString().padStart(2, '0')

    /** The phone's local date and minute of the day, which the rules work in. */
    fun moment(now: ZonedDateTime): BirthdayMoment = BirthdayMoment(dateKey(now.toLocalDate()), now.hour * 60 + now.minute)

    /** A rules moment back as a time in `zone`. One that has already passed is set a minute ahead. */
    fun wakeMillis(moment: BirthdayMoment, zone: ZoneId, nowMillis: Long): Long {
        require(BirthdayRules.isLocalDateKey(moment.date) && moment.minuteOfDay in 0 until BirthdayRules.MINUTES_PER_DAY)
        val at = LocalDate.parse(moment.date).atTime(moment.minuteOfDay / 60, moment.minuteOfDay % 60)
            .atZone(zone).toInstant().toEpochMilli()
        return if (at > nowMillis) at else nowMillis + LATE_WAKE_DELAY_MILLIS
    }

    /** Tomorrow at 00:01, for a run that could not work out its wakes. */
    fun fallbackDaily(now: ZonedDateTime): Long =
        wakeMillis(BirthdayMoment(BirthdayRules.addDays(moment(now).date, 1), FALLBACK_DAILY_MINUTE), now.zone, now.toInstant().toEpochMilli())

    private fun notAfter(left: BirthdayMoment, right: BirthdayMoment): Boolean {
        val byDate = left.date.compareTo(right.date)
        return byDate < 0 || (byDate == 0 && left.minuteOfDay <= right.minuteOfDay)
    }

    /**
     * Stands in for an unreadable state file: today counts as evaluated, with the markers today's
     * daily run would have written, and every wish moment already past counts as sent. Nothing that
     * went out before goes out again; a notice due today may be skipped.
     */
    fun rebuiltState(rules: BirthdayReminderRules, now: BirthdayMoment): BirthdayReminderState {
        val leads = listOf(0) + (if (rules.dayBefore) listOf(1) else emptyList()) + (if (rules.weekBefore) listOf(7) else emptyList())
        val milestones = LinkedHashMap<String, Int>()
        val wishes = mutableListOf<String>()
        for (row in rules.birthdays) {
            val occurrence = BirthdayRules.nextOccurrence(row.month, row.day, now.date)
            val key = BirthdayRules.reminderKey(row.id, occurrence.date)
            leads.firstOrNull { it >= occurrence.daysUntil }?.let { milestones[key] = it }
            if (!row.wishReminder) continue
            val wish = BirthdayMoment(BirthdayRules.addDays(occurrence.date, -1), BirthdayRules.MINUTES_PER_DAY - rules.wishLeadMinutes)
            if (notAfter(wish, now)) wishes.add(key)
        }
        return BirthdayRules.normalizeState(BirthdayReminderState(now.date, milestones, wishes))
    }

    /** The test notification's text: the nearest birthdays, said the way the daily notice says it. */
    fun testMessage(rules: BirthdayReminderRules, today: String): String {
        val upcoming = rules.birthdays.map { row ->
            BirthdayMilestoneItem(row.id, row.name, BirthdayRules.nextOccurrence(row.month, row.day, today).daysUntil)
        }
        val nearest = upcoming.minOfOrNull { it.daysUntil } ?: return NO_BIRTHDAYS_MESSAGE
        return BirthdayRules.milestoneMessage(upcoming.filter { it.daysUntil == nearest })
    }
}

/**
 * Runs the shared reminder rules on the phone. Every run reads the rules and the state, evaluates,
 * saves the state before anything is posted, refreshes the widget and, in `finally`, sets both
 * wakes again from nextWakes. There is no repeating alarm: each run sets one daily and at most one
 * wish wake. Runs never overlap, also between the receiver and the activity.
 */
class BirthdayScheduler(
    private val clock: BirthdayClock,
    private val files: BirthdayFiles,
    private val alarms: BirthdayAlarms,
    private val notices: BirthdayNotices,
    private val device: BirthdayDevice,
    private val waitToRetryWish: () -> Unit = { Thread.sleep(250) },
) {
    fun evaluateAndSchedule(trigger: BirthdayTrigger): BirthdayRun = synchronized(lock) { run(trigger) }

    private inline fun attempt(block: () -> Unit) {
        try { block() } catch (_: Exception) { /* each step fails on its own */ }
    }

    private fun run(trigger: BirthdayTrigger): BirthdayRun {
        val now = clock.now()
        val rules = when (val stored = try { files.readRules() } catch (_: Exception) { StoredRules.Unreadable }) {
            is StoredRules.Found -> stored.rules
            StoredRules.Missing -> null
            StoredRules.Unreadable -> {
                // No notice from rules that cannot be read. The daily wake already set stays; only
                // one that just fired or was cleared by a restart is set again, for 00:01 tomorrow.
                if (trigger.leavesNoDailyWake) attempt { alarms.setDaily(BirthdaySchedule.fallbackDaily(now)) }
                attempt { device.refreshWidget() }
                return BirthdayRun.RULES_UNREADABLE
            }
        }
        if (rules == null || !BirthdaySchedule.active(rules)) {
            switchOff()
            return BirthdayRun.OFF
        }
        attempt { device.setReceiverEnabled(true) }
        val flags = try { notices.canNotify() } catch (_: Exception) { BirthdayNotifyFlags(daily = false, wish = false) }
        var moment: BirthdayMoment? = null
        var known: BirthdayReminderState? = null
        var saved = false
        try {
            val current = BirthdaySchedule.moment(now)
            moment = current
            val state = when (val read = try { files.readState() } catch (_: Exception) { StoredState.Unreadable }) {
                is StoredState.Found -> read.state
                StoredState.Missing -> BirthdayRules.normalizeState(null)
                StoredState.Unreadable -> BirthdaySchedule.rebuiltState(rules, current)
            }
            known = state
            val result = BirthdayRules.evaluate(
                rules, state, current.date, current.minuteOfDay, flags,
                housekeeping = trigger == BirthdayTrigger.DAILY_WAKE,
            )
            // Saved before posting, so a notice that went out is never sent twice.
            files.writeState(result.state)
            known = result.state
            saved = true
            result.milestone?.let { notice -> attempt { notices.postMilestone(notice) } }
            postWishes(result.wishes, state)
        } catch (_: Exception) {
            // Nothing more is posted; the wakes below are still set.
        } finally {
            attempt { device.refreshWidget() }
            schedule(rules, known, saved, moment, flags, now)
        }
        return BirthdayRun.EVALUATED
    }

    private fun postWishes(wishes: List<BirthdayWishNotice>, previous: BirthdayReminderState) {
        val failed = mutableSetOf<Pair<String, String>>()
        for (wish in wishes) {
            try {
                notices.postWish(wish)
            } catch (_: Exception) {
                failed += wish.birthdayId to wish.date
            }
        }
        if (failed.isEmpty()) return
        // One wait for the whole batch on the birthday worker. No new alarm or persisted retry.
        waitToRetryWish()
        if (!notices.canNotify().wish) return
        val rules = (files.readRules() as? StoredRules.Found)?.rules ?: return
        val now = BirthdaySchedule.moment(clock.now())
        val due = BirthdayRules.evaluate(rules, previous, now.date, now.minuteOfDay, BirthdayNotifyFlags(daily = false, wish = true))
        for (wish in due.wishes) {
            if ((wish.birthdayId to wish.date) in failed) attempt { notices.postWish(wish) }
        }
    }

    /**
     * A state that was not saved never asks for a wish wake right now, so a failing disk cannot
     * wake the phone every minute. The 00:01 daily wake runs the wish part again inside its window.
     */
    private fun schedule(
        rules: BirthdayReminderRules,
        state: BirthdayReminderState?,
        saved: Boolean,
        moment: BirthdayMoment?,
        flags: BirthdayNotifyFlags,
        now: ZonedDateTime,
    ) {
        try {
            val at = moment ?: BirthdaySchedule.moment(now)
            val wakeFlags = if (saved) flags else flags.copy(wish = false)
            val wakes = BirthdayRules.nextWakes(rules, state ?: BirthdayRules.normalizeState(null), at.date, at.minuteOfDay, wakeFlags)
            val nowMillis = now.toInstant().toEpochMilli()
            alarms.setDaily(BirthdaySchedule.wakeMillis(wakes.daily, now.zone, nowMillis))
            val wish = wakes.wish
            if (wish == null) alarms.cancelWish() else alarms.setWish(BirthdaySchedule.wakeMillis(wish, now.zone, nowMillis))
        } catch (_: Exception) {
            attempt { alarms.setDaily(BirthdaySchedule.fallbackDaily(now)) }
        }
    }

    /** Switched off or never published: no alarms, no shown notices, and nothing wakes the app. */
    private fun switchOff() {
        attempt { alarms.cancelWish() }
        attempt { alarms.cancelDaily() }
        attempt { notices.cancelAll() }
        attempt { device.setReceiverEnabled(false) }
        attempt { device.refreshWidget() }
    }

    companion object {
        private val lock = Any()
    }
}
