package app.valrecall.mobile

import org.json.JSONArray
import org.json.JSONObject

/** The rows a publish keeps, in input order, and the ids of the rows it dropped. */
data class BirthdayRows(val rows: List<BirthdayRuleRow>, val dropped: List<String>)

/** A checked 'birthdays.publish' payload. Its rules hold only the rows that passed. */
data class BirthdayPublish(val sequence: Long, val rules: BirthdayReminderRules, val dropped: List<String>)

/**
 * The bridge boundary for 'birthdays.publish'. A request the envelope refuses gets no reply, so the
 * envelope never fails because of a row: rows are checked one at a time when the request is
 * handled, a bad one is left out, and only its id goes back to the page. The row rules are the
 * ones the web app applies before it sends, so a well-behaved page never has a row dropped here.
 */
object BirthdayPolicy {
    const val NAME_MAX = 40
    const val WISH_LEAD_MIN = 1
    const val WISH_LEAD_MAX = 60
    /** The largest integer a JavaScript number holds exactly. */
    const val MAX_SEQUENCE = 9_007_199_254_740_991L
    private val publishKeys = setOf("sequence", "rules")
    private val ruleKeys = setOf("version", "enabled", "dailyTime", "dayBefore", "weekBefore", "wishLeadMinutes", "birthdays")
    private val rowKeys = setOf("id", "name", "month", "day", "wishReminder")

    private class Envelope(val sequence: Long, val settings: BirthdayReminderRules, val rows: JSONArray)

    private fun fail(message: String): Nothing = throw IllegalArgumentException(message)

    private fun keys(value: JSONObject): Set<String> = value.keys().asSequence().toSet()

    /** A JSON integer as org.json reads one; a decimal or any other type is not one. */
    private fun integer(value: Any?): Long? = when (value) {
        is Int -> value.toLong()
        is Long -> value
        else -> null
    }

    private fun flag(value: Any?): Boolean = value as? Boolean ?: fail("生日提醒设置无效。")

    private fun envelope(payload: JSONObject): Envelope {
        if (keys(payload) != publishKeys) fail("生日提醒数据结构无效。")
        val sequence = integer(payload.opt("sequence"))?.takeIf { it in 1L..MAX_SEQUENCE } ?: fail("生日提醒序号无效。")
        val rules = payload.opt("rules") as? JSONObject ?: fail("生日提醒数据结构无效。")
        if (keys(rules) != ruleKeys) fail("生日提醒数据结构无效。")
        if (integer(rules.opt("version")) != BirthdayRules.RULES_VERSION.toLong()) fail("生日提醒版本不支持。")
        val dailyTime = rules.opt("dailyTime") as? String
        if (dailyTime == null || !BirthdayRules.isTaskTime(dailyTime)) fail("生日提醒时间无效。")
        val lead = integer(rules.opt("wishLeadMinutes"))
        if (lead == null || lead < WISH_LEAD_MIN || lead > WISH_LEAD_MAX) fail("卡点提前量无效。")
        val rows = rules.opt("birthdays") as? JSONArray ?: fail("生日提醒数据结构无效。")
        if (rows.length() > BirthdayRules.RULES_MAX_ROWS) fail("生日太多。")
        val settings = BirthdayReminderRules(
            enabled = flag(rules.opt("enabled")),
            dailyTime = dailyTime,
            dayBefore = flag(rules.opt("dayBefore")),
            weekBefore = flag(rules.opt("weekBefore")),
            wishLeadMinutes = lead.toInt(),
            birthdays = emptyList(),
        )
        return Envelope(sequence, settings, rows)
    }

    /** The envelope only, for NativePolicy.parseRequest. A bad row never fails it. */
    fun validatePublish(payload: JSONObject) {
        envelope(payload)
    }

    /** The envelope, then every row: for handling an accepted request, or reading a stored one back. */
    fun readPublish(payload: JSONObject): BirthdayPublish {
        val checked = envelope(payload)
        val accepted = acceptRows(checked.rows)
        return BirthdayPublish(checked.sequence, checked.settings.copy(birthdays = accepted.rows), accepted.dropped)
    }

    /** What JavaScript's String.prototype.trim removes, so a name blank on the web is blank here. */
    private fun jsWhitespace(char: Char): Boolean = when (char) {
        '\u0009', '\u000A', '\u000B', '\u000C', '\u000D', ' ', '\u00A0', '\u1680',
        '\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF' -> true
        else -> char in '\u2000'..'\u200A'
    }

    /** C0 controls, DEL and C1 controls. */
    private fun hasControlCharacter(text: String): Boolean = text.any { it.code <= 0x1F || it.code in 0x7F..0x9F }

    /** Not blank, at most 40 UTF-16 units, no control character. Kept exactly as sent. */
    private fun validName(name: String): Boolean =
        !name.all(::jsWhitespace) && name.length <= NAME_MAX && !hasControlCharacter(name)

    private fun row(value: Any?): BirthdayRuleRow? {
        if (value !is JSONObject || keys(value) != rowKeys) return null
        val id = value.opt("id") as? String ?: return null
        val name = value.opt("name") as? String ?: return null
        val month = integer(value.opt("month")) ?: return null
        val day = integer(value.opt("day")) ?: return null
        val wishReminder = value.opt("wishReminder") as? Boolean ?: return null
        if (!BirthdayRules.isSyncId(id) || !validName(name)) return null
        if (month !in 1L..12L || day !in 1L..31L || !BirthdayRules.isBirthdayMonthDay(month.toInt(), day.toInt())) return null
        return BirthdayRuleRow(id, name, month.toInt(), day.toInt(), wishReminder)
    }

    /**
     * Keeps each valid row in input order. A repeated id keeps its first valid row, and at most
     * BirthdayRules.RULES_MAX_ROWS rows are kept. `dropped` lists the string id of every row left
     * out, in input order and each once, never one that is kept; a row without a string id is
     * left out silently.
     */
    fun acceptRows(rows: JSONArray): BirthdayRows {
        val kept = mutableListOf<BirthdayRuleRow>()
        val seen = HashSet<String>()
        val rejected = mutableListOf<String>()
        for (index in 0 until rows.length()) {
            val raw = rows.opt(index)
            val row = row(raw)
            if (row == null || row.id in seen || kept.size >= BirthdayRules.RULES_MAX_ROWS) {
                val id = (raw as? JSONObject)?.opt("id")
                if (id is String) rejected.add(id)
                continue
            }
            seen.add(row.id)
            kept.add(row)
        }
        return BirthdayRows(kept, rejected.distinct().filter { it !in seen })
    }

    /** The publish as readPublish reads it, for keeping the accepted rules on the device. */
    fun publishJson(publish: BirthdayPublish): JSONObject {
        val rules = publish.rules
        val rows = JSONArray()
        rules.birthdays.forEach { row ->
            rows.put(
                JSONObject().put("id", row.id).put("name", row.name).put("month", row.month).put("day", row.day)
                    .put("wishReminder", row.wishReminder),
            )
        }
        return JSONObject().put("sequence", publish.sequence).put(
            "rules",
            JSONObject().put("version", rules.version).put("enabled", rules.enabled).put("dailyTime", rules.dailyTime)
                .put("dayBefore", rules.dayBefore).put("weekBefore", rules.weekBefore)
                .put("wishLeadMinutes", rules.wishLeadMinutes).put("birthdays", rows),
        )
    }
}
