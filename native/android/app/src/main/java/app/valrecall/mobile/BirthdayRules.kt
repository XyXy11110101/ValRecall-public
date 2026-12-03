package app.valrecall.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit

/** One published birthday. The phone never receives the wish text, the note or the birth year. */
data class BirthdayRuleRow(
    val id: String,
    val name: String,
    val month: Int,
    val day: Int,
    val wishReminder: Boolean,
)

/** The reminder rules the page publishes. A switched-off feature publishes no birthdays. */
data class BirthdayReminderRules(
    val enabled: Boolean,
    val dailyTime: String,
    val dayBefore: Boolean,
    val weekBefore: Boolean,
    val wishLeadMinutes: Int,
    val birthdays: List<BirthdayRuleRow>,
) {
    val version: Int get() = BirthdayRules.RULES_VERSION
}

/**
 * Per-device memory of what was already notified. Keys are "<id>|<occurrence date>". `milestones`
 * holds the smallest lead (0, 1 or 7 days) already notified for an occurrence; `wishes` holds the
 * wish keys already sent, sorted by occurrence date, then by key, comparing UTF-16 code units.
 */
data class BirthdayReminderState(
    /** The date of the latest daily slot already covered. */
    val lastEvaluationDate: String?,
    val milestones: Map<String, Int>,
    val wishes: List<String>,
) {
    val version: Int get() = BirthdayRules.STATE_VERSION
}

data class BirthdayNotifyFlags(val daily: Boolean, val wish: Boolean)

data class BirthdayMilestoneNotice(val title: String, val message: String, val birthdayIds: List<String>)

data class BirthdayWishNotice(val birthdayId: String, val date: String, val title: String, val message: String)

data class BirthdayReminderEvaluation(
    val state: BirthdayReminderState,
    val milestone: BirthdayMilestoneNotice?,
    val wishes: List<BirthdayWishNotice>,
)

/** A local date key and a minute of that day, 0 through 1439. */
data class BirthdayMoment(val date: String, val minuteOfDay: Int)

data class BirthdayWakes(val daily: BirthdayMoment, val wish: BirthdayMoment?)

data class BirthdayMilestoneItem(val id: String, val name: String, val daysUntil: Int)

data class BirthdayOccurrence(val date: String, val daysUntil: Int)

/**
 * The phone's mirror of the web app's birthday reminder rules (src/models/birthday-reminders.ts).
 * Both sides replay src/models/birthday-vectors.json. Time always arrives as a local date key plus
 * a minute of the day; the caller converts from the phone's own time zone. Every string order
 * compares UTF-16 code units, which is what Kotlin's String comparison does.
 */
object BirthdayRules {
    /** The "version" of the shared vectors file. A JVM test and a web test both compare it. */
    const val VECTORS_VERSION = 1
    const val RULES_VERSION = 1
    const val STATE_VERSION = 1
    const val REMINDER_TITLE = "ValRecall 生日"
    const val RULES_MAX_ROWS = 1000
    const val MAX_REMINDER_MILESTONES = 2000
    const val MAX_REMINDER_WISHES = 2000
    /** Markers are kept until this many days after the occurrence date. */
    const val REMINDER_MARKER_DAYS = 2
    const val MILESTONE_NAMES_SHOWN = 3
    const val MILESTONE_NAME_CODE_POINTS = 12
    const val WIDGET_NAME_CODE_POINTS = 8
    const val WIDGET_WINDOW_DAYS = 7
    const val MINUTES_PER_DAY = 1440
    /** On the birthday itself a missed wish reminder may still go out until 01:00. */
    private const val WISH_WINDOW_END_MINUTE = 60
    private val milestoneLeads = listOf(0, 1, 7)
    private val syncIdPattern = Regex("[A-Za-z0-9_-]{1,100}")
    private val datePattern = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")
    private val timePattern = Regex("[0-9]{2}:[0-9]{2}")
    /** Days per month with February 29 always allowed, since a birth year may be unknown. */
    private val monthDays = intArrayOf(31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
    private val byDaysThenName = compareBy<BirthdayMilestoneItem>({ it.daysUntil }, { it.name }, { it.id })

    /** The sync id rule: 1 to 100 letters, digits, "_" or "-". */
    fun isSyncId(value: Any?): Boolean = value is String && syncIdPattern.matches(value)

    /** A real calendar date written as YYYY-MM-DD, from year 1 on. */
    fun isLocalDateKey(value: Any?): Boolean {
        if (value !is String || !datePattern.matches(value)) return false
        val year = value.substring(0, 4).toInt()
        val month = value.substring(5, 7).toInt()
        val day = value.substring(8, 10).toInt()
        if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false
        return day <= YearMonth.of(year, month).lengthOfMonth()
    }

    /** HH:MM from 00:00 through 23:59. */
    fun isTaskTime(value: Any?): Boolean {
        if (value !is String || !timePattern.matches(value)) return false
        val hours = value.substring(0, 2).toInt()
        val minutes = value.substring(3, 5).toInt()
        return hours <= 23 && minutes <= 59
    }

    fun isLeapYear(year: Int): Boolean = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0

    /** Month 1..12 and a day that month can hold, with February 29 always allowed. */
    fun isBirthdayMonthDay(month: Int, day: Int): Boolean =
        month in 1..12 && day >= 1 && day <= monthDays[month - 1]

    private fun parseDate(key: String): LocalDate {
        require(isLocalDateKey(key)) { "Invalid local calendar date: $key" }
        return LocalDate.parse(key)
    }

    /** The same text the web app writes: the year padded to four digits, never a plus sign. */
    private fun dateKey(date: LocalDate): String =
        "${date.year.toString().padStart(4, '0')}-${date.monthValue.toString().padStart(2, '0')}-" +
            date.dayOfMonth.toString().padStart(2, '0')

    fun addDays(date: String, days: Int): String = dateKey(parseDate(date).plusDays(days.toLong()))

    /** Whole calendar days from `from` to `to`; negative when `to` is the earlier date. */
    fun calendarDaysBetween(from: String, to: String): Int =
        ChronoUnit.DAYS.between(parseDate(from), parseDate(to)).toInt()

    /** The date key of the birthday in `year`. February 29 falls on February 28 in other years. */
    fun occurrenceInYear(month: Int, day: Int, year: Int): String {
        require(isBirthdayMonthDay(month, day)) { "Invalid birthday month or day." }
        require(year in 1..9999) { "Invalid birthday year." }
        val actualDay = if (month == 2 && day == 29 && !isLeapYear(year)) 28 else day
        return dateKey(LocalDate.of(year, month, actualDay))
    }

    /** This year's occurrence when it is today or later, otherwise next year's. */
    fun nextOccurrence(month: Int, day: Int, today: String): BirthdayOccurrence {
        require(isLocalDateKey(today)) { "Invalid local calendar date: $today" }
        val year = today.substring(0, 4).toInt()
        var date = occurrenceInYear(month, day, year)
        if (date < today) date = occurrenceInYear(month, day, year + 1)
        return BirthdayOccurrence(date, calendarDaysBetween(today, date))
    }

    private fun occurrenceOf(row: BirthdayRuleRow, today: String): BirthdayOccurrence =
        nextOccurrence(row.month, row.day, today)

    /** Cuts `text` to `max` Unicode code points and adds "…" only when something was cut. */
    fun truncateCodePoints(text: String, max: Int): String {
        require(max >= 0) { "Code point limit must be an integer." }
        if (text.codePointCount(0, text.length) <= max) return text
        return text.substring(0, text.offsetByCodePoints(0, max)) + "…"
    }

    fun reminderKey(id: String, date: String): String = "$id|$date"

    /** The occurrence date of a well-formed key, otherwise null. */
    private fun keyDate(key: String): String? {
        val parts = key.split('|')
        if (parts.size != 2) return null
        return if (isSyncId(parts[0]) && isLocalDateKey(parts[1])) parts[1] else null
    }

    /** A JSON integer as org.json reads one; a decimal or any other type is not one. */
    private fun jsonInteger(value: Any?): Long? = when (value) {
        is Int -> value.toLong()
        is Long -> value
        else -> null
    }

    private fun milestoneLead(value: Any?): Int? {
        val lead = jsonInteger(value) ?: return null
        return milestoneLeads.firstOrNull { it.toLong() == lead }
    }

    /** Sorted by occurrence date, then key; only the newest `limit` keys are kept. */
    private fun newestKeys(keys: Iterable<String>, limit: Int): List<String> {
        val sorted = keys.distinct().sortedWith(compareBy<String>({ keyDate(it) ?: "" }, { it }))
        return if (sorted.size > limit) sorted.subList(sorted.size - limit, sorted.size).toList() else sorted
    }

    private fun boundedMilestones(milestones: Map<String, Int>): Map<String, Int> {
        val kept = LinkedHashMap<String, Int>()
        for (key in newestKeys(milestones.keys, MAX_REMINDER_MILESTONES)) {
            val lead = milestones[key]
            if (lead != null) kept[key] = lead
        }
        return kept
    }

    private fun normalized(lastEvaluationDate: Any?, milestones: Map<String, Any?>, wishes: List<Any?>): BirthdayReminderState {
        val leads = LinkedHashMap<String, Int>()
        for ((key, value) in milestones) {
            val lead = milestoneLead(value)
            if (keyDate(key) != null && lead != null) leads[key] = lead
        }
        val sent = wishes.filterIsInstance<String>().filter { keyDate(it) != null }
        return BirthdayReminderState(
            lastEvaluationDate = if (isLocalDateKey(lastEvaluationDate)) lastEvaluationDate as String else null,
            milestones = boundedMilestones(leads),
            wishes = newestKeys(sent, MAX_REMINDER_WISHES),
        )
    }

    /**
     * Drops malformed entries one by one, never a whole map, and applies the size limits. Takes a
     * stored JSON object or a state; anything else reads as an empty state. The version is not
     * checked: there is only one.
     */
    fun normalizeState(value: Any?): BirthdayReminderState = when (value) {
        is BirthdayReminderState -> normalized(value.lastEvaluationDate, value.milestones, value.wishes)
        is JSONObject -> {
            val map = value.opt("milestones") as? JSONObject
            val list = value.opt("wishes") as? JSONArray
            val milestones = if (map == null) emptyMap() else map.keys().asSequence().associateWith { map.opt(it) }
            val wishes = if (list == null) emptyList() else (0 until list.length()).map { list.opt(it) }
            normalized(value.opt("lastEvaluationDate"), milestones, wishes)
        }
        else -> normalized(null, emptyMap(), emptyList())
    }

    /** The state as stored; normalizeState reads it back. */
    fun stateJson(state: BirthdayReminderState): JSONObject {
        val milestones = JSONObject()
        state.milestones.forEach { (key, lead) -> milestones.put(key, lead) }
        return JSONObject()
            .put("version", STATE_VERSION)
            .put("lastEvaluationDate", state.lastEvaluationDate ?: JSONObject.NULL)
            .put("milestones", milestones)
            .put("wishes", JSONArray(state.wishes))
    }

    private fun clockMinutes(time: String): Int {
        require(isTaskTime(time)) { "Invalid reminder time: $time" }
        return time.substring(0, 2).toInt() * 60 + time.substring(3, 5).toInt()
    }

    private fun assertMoment(today: String, minuteOfDay: Int) {
        require(isLocalDateKey(today)) { "Invalid local calendar date: $today" }
        require(minuteOfDay in 0 until MINUTES_PER_DAY) { "Minute of day must be an integer from 0 through 1439." }
    }

    private fun enabledLeads(rules: BirthdayReminderRules): List<Int> =
        listOf(0) + (if (rules.dayBefore) listOf(1) else emptyList()) + (if (rules.weekBefore) listOf(7) else emptyList())

    private fun dayLabel(daysUntil: Int): String = when (daysUntil) {
        0 -> "今天"
        1 -> "明天"
        else -> "$daysUntil 天后"
    }

    /** One combined line: at most three names, grouped by day, then the count of the rest. */
    fun milestoneMessage(items: List<BirthdayMilestoneItem>): String {
        if (items.isEmpty()) return ""
        val ordered = items.sortedWith(byDaysThenName)
        val shown = ordered.take(MILESTONE_NAMES_SHOWN)
        val groups = mutableListOf<Pair<Int, MutableList<String>>>()
        for (item in shown) {
            val name = truncateCodePoints(item.name, MILESTONE_NAME_CODE_POINTS)
            val last = groups.lastOrNull()
            if (last != null && last.first == item.daysUntil) last.second.add(name)
            else groups.add(item.daysUntil to mutableListOf(name))
        }
        val text = groups.joinToString("，") { (daysUntil, names) -> "${dayLabel(daysUntil)}是${names.joinToString("、")}的生日" }
        val rest = ordered.size - shown.size
        return if (rest > 0) "$text，另有 $rest 人。" else "$text。"
    }

    /** Before midnight the minutes left are counted from the current clock; after it, "today". */
    fun wishMessage(name: String, daysUntil: Int, minuteOfDay: Int): String {
        val shown = truncateCodePoints(name, MILESTONE_NAME_CODE_POINTS)
        if (daysUntil == 0) return "今天是${shown}的生日。"
        return "还有 ${MINUTES_PER_DAY - minuteOfDay} 分钟就是${shown}的生日。"
    }

    private fun pruneMilestones(milestones: Map<String, Int>, cutoff: String): MutableMap<String, Int> {
        val kept = LinkedHashMap<String, Int>()
        for ((key, lead) in milestones) {
            val date = keyDate(key)
            if (date != null && date >= cutoff) kept[key] = lead
        }
        return kept
    }

    /**
     * One evaluation. The daily part runs for today's slot once the daily time is reached, and runs
     * at once as a catch-up when yesterday's slot was missed; it catches up by milestone (7, 1, 0 days
     * before). A catch-up before the daily time covers only yesterday's slot, so today's slot still
     * runs at the daily time, and markers keep it from repeating a notice. The wish part runs on
     * every call. When a birthday's wish goes out on the day itself, the same evaluation leaves that
     * birthday out of the milestone notice, whose line would say the same. A part whose notification
     * channel is unavailable does not run and does not touch its markers, so it can catch up later.
     *
     * `housekeeping` is true only for a run started by the daily wake from nextWakes (at the daily
     * time or at 00:01). Such a run sends a missed-slot catch-up only once today's daily time is
     * reached, so the 00:01 wake never notifies in the night. Any other start, such as a restart, an
     * app start, a publish, a permission grant or the wish wake, catches up at once.
     *
     * The returned state is normalised like normalizeState, except that switched-off rules return
     * the given state unchanged. The caller saves it before posting any notice.
     */
    fun evaluate(
        rules: BirthdayReminderRules,
        state: BirthdayReminderState,
        today: String,
        minuteOfDay: Int,
        canNotify: BirthdayNotifyFlags,
        housekeeping: Boolean = false,
    ): BirthdayReminderEvaluation {
        assertMoment(today, minuteOfDay)
        if (!rules.enabled) return BirthdayReminderEvaluation(state, null, emptyList())
        val current = normalizeState(state)
        val cutoff = addDays(today, -REMINDER_MARKER_DAYS)
        var lastEvaluationDate = current.lastEvaluationDate
        var milestones: MutableMap<String, Int> = LinkedHashMap(current.milestones)
        var wishKeys: List<String> = current.wishes
        val notified = mutableListOf<BirthdayMilestoneItem>()
        val wishes = mutableListOf<BirthdayWishNotice>()

        if (canNotify.daily) {
            val yesterday = addDays(today, -1)
            val reached = minuteOfDay >= clockMinutes(rules.dailyTime)
            val missedSlot = lastEvaluationDate != null && lastEvaluationDate < yesterday
            val slotDue = reached && lastEvaluationDate != today
            val catchUp = !reached && missedSlot && !housekeeping
            if (slotDue || catchUp) {
                val leads = enabledLeads(rules)
                for (row in rules.birthdays) {
                    val (date, daysUntil) = occurrenceOf(row, today)
                    val due = leads.firstOrNull { it >= daysUntil } ?: continue
                    val key = reminderKey(row.id, date)
                    val marker = milestones[key]
                    if (marker != null && due >= marker) continue
                    milestones[key] = due
                    notified.add(BirthdayMilestoneItem(row.id, row.name, daysUntil))
                }
                milestones = pruneMilestones(milestones, cutoff)
                lastEvaluationDate = if (reached) today else yesterday
            } else if (lastEvaluationDate == null) {
                // One day of grace before the missed-slot rule can fire on a fresh state.
                lastEvaluationDate = yesterday
            }
        }

        val wishedToday = HashSet<String>()
        if (canNotify.wish) {
            val sent = HashSet(wishKeys)
            val added = wishKeys.toMutableList()
            val due = mutableListOf<Pair<BirthdayMilestoneItem, String>>()
            for (row in rules.birthdays) {
                if (!row.wishReminder) continue
                val (date, daysUntil) = occurrenceOf(row, today)
                val open = (daysUntil == 1 && minuteOfDay >= MINUTES_PER_DAY - rules.wishLeadMinutes) ||
                    (daysUntil == 0 && minuteOfDay < WISH_WINDOW_END_MINUTE)
                val key = reminderKey(row.id, date)
                if (!open || key in sent) continue
                sent.add(key)
                added.add(key)
                due.add(BirthdayMilestoneItem(row.id, row.name, daysUntil) to date)
            }
            for ((item, date) in due.sortedWith { left, right -> byDaysThenName.compare(left.first, right.first) }) {
                if (item.daysUntil == 0) wishedToday.add(item.id)
                wishes.add(BirthdayWishNotice(item.id, date, REMINDER_TITLE, wishMessage(item.name, item.daysUntil, minuteOfDay)))
            }
            wishKeys = added.filter { (keyDate(it) ?: "") >= cutoff }
        }

        // The marker is still written; only the duplicate line is left out.
        val announced = notified
            .filter { it.daysUntil != 0 || it.id !in wishedToday }
            .sortedWith(byDaysThenName)
        val milestone = if (announced.isEmpty()) null
        else BirthdayMilestoneNotice(REMINDER_TITLE, milestoneMessage(announced), announced.map { it.id })

        return BirthdayReminderEvaluation(
            BirthdayReminderState(lastEvaluationDate, boundedMilestones(milestones), newestKeys(wishKeys, MAX_REMINDER_WISHES)),
            milestone,
            wishes,
        )
    }

    private fun compareMoments(left: BirthdayMoment, right: BirthdayMoment): Int {
        val byDate = left.date.compareTo(right.date)
        return if (byDate != 0) byDate else left.minuteOfDay.compareTo(right.minuteOfDay)
    }

    private fun nextWishWake(
        rules: BirthdayReminderRules,
        state: BirthdayReminderState,
        now: BirthdayMoment,
        wishAvailable: Boolean,
    ): BirthdayMoment? {
        val sent = HashSet(state.wishes)
        fun momentFor(date: String) = BirthdayMoment(addDays(date, -1), MINUTES_PER_DAY - rules.wishLeadMinutes)
        var earliest: BirthdayMoment? = null
        for (row in rules.birthdays) {
            if (!row.wishReminder) continue
            val occurrence = occurrenceOf(row, now.date)
            var moment = momentFor(occurrence.date)
            val passed = compareMoments(moment, now) <= 0
            val windowClosed = occurrence.daysUntil == 0 && now.minuteOfDay >= WISH_WINDOW_END_MINUTE
            if (windowClosed || reminderKey(row.id, occurrence.date) in sent || (passed && !wishAvailable)) {
                val year = occurrence.date.substring(0, 4).toInt() + 1
                moment = momentFor(occurrenceInYear(row.month, row.day, year))
            } else if (passed) {
                moment = now.copy()
            }
            val first = earliest
            if (first == null || compareMoments(moment, first) < 0) earliest = moment
        }
        return earliest
    }

    /**
     * When to wake next. The daily wake is today's daily time while today's slot is pending,
     * otherwise the earlier of tomorrow's daily time and tomorrow at 00:01. The wish wake is the
     * earliest unsent wish moment, or now while a passed moment's window is still open. While the
     * wish channel is unavailable (`canNotify.wish` false) a passed moment is skipped for the
     * following year's, so a blocked channel never asks to wake at once again; the caller evaluates
     * again when the channel comes back. Without `canNotify` both channels count as available.
     */
    fun nextWakes(
        rules: BirthdayReminderRules,
        state: BirthdayReminderState,
        today: String,
        minuteOfDay: Int,
        canNotify: BirthdayNotifyFlags? = null,
    ): BirthdayWakes {
        assertMoment(today, minuteOfDay)
        val current = normalizeState(state)
        val dailyMinute = clockMinutes(rules.dailyTime)
        val pending = minuteOfDay < dailyMinute && current.lastEvaluationDate != today
        val daily = if (pending) BirthdayMoment(today, dailyMinute)
        else BirthdayMoment(addDays(today, 1), minOf(dailyMinute, 1))
        val wishAvailable = canNotify?.wish ?: true
        val wish = if (rules.enabled) nextWishWake(rules, current, BirthdayMoment(today, minuteOfDay), wishAvailable) else null
        return BirthdayWakes(daily, wish)
    }

    /** The nearest birthday within seven days, for the home-screen widget. */
    fun widgetLine(rules: BirthdayReminderRules, today: String): String? {
        require(isLocalDateKey(today)) { "Invalid local calendar date: $today" }
        if (!rules.enabled) return null
        val near = rules.birthdays.mapNotNull { row ->
            val daysUntil = occurrenceOf(row, today).daysUntil
            if (daysUntil <= WIDGET_WINDOW_DAYS) BirthdayMilestoneItem(row.id, row.name, daysUntil) else null
        }
        val first = near.sortedWith(byDaysThenName).firstOrNull() ?: return null
        val count = near.count { it.daysUntil == first.daysUntil }
        val name = truncateCodePoints(first.name, WIDGET_NAME_CODE_POINTS)
        return "${dayLabel(first.daysUntil)}$name${if (count > 1) "等 $count 人" else ""}生日"
    }
}
