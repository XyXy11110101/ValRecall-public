package app.valrecall.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Each limit of a 'birthdays.publish' payload, just inside and just outside. */
class BirthdayPolicyTest {
    private fun row(
        id: Any = "birthday-one",
        name: Any = "妈妈",
        month: Any = 3,
        day: Any = 5,
        wishReminder: Any = false,
    ): JSONObject = JSONObject().put("id", id).put("name", name).put("month", month).put("day", day).put("wishReminder", wishReminder)

    private fun rulesOf(rows: List<Any> = listOf(row())): JSONObject = JSONObject()
        .put("version", 1).put("enabled", true).put("dailyTime", "09:00").put("dayBefore", true)
        .put("weekBefore", true).put("wishLeadMinutes", 5).put("birthdays", JSONArray(rows))

    private fun payload(rules: JSONObject = rulesOf(), sequence: Any = 1): JSONObject =
        JSONObject().put("sequence", sequence).put("rules", rules)

    /** The phone reads the request text, so every check runs on what org.json parses back. */
    private fun wire(value: JSONObject): JSONObject = JSONObject(value.toString())

    private fun accepts(label: String, value: JSONObject) {
        try {
            BirthdayPolicy.validatePublish(wire(value))
        } catch (error: IllegalArgumentException) {
            throw AssertionError("$label was refused: ${error.message}", error)
        }
    }

    private fun refuses(label: String, value: JSONObject) {
        assertThrows(label, IllegalArgumentException::class.java) { BirthdayPolicy.validatePublish(wire(value)) }
        assertThrows(label, IllegalArgumentException::class.java) { BirthdayPolicy.readPublish(wire(value)) }
    }

    private fun refusesText(label: String, text: String) {
        assertThrows(label, IllegalArgumentException::class.java) { BirthdayPolicy.validatePublish(JSONObject(text)) }
    }

    private fun accept(vararg rows: Any): BirthdayRows = BirthdayPolicy.acceptRows(JSONArray(JSONArray(rows.toList()).toString()))

    private fun kept(label: String, value: JSONObject) {
        val result = accept(value)
        assertEquals(label, 1, result.rows.size)
        assertEquals(label, emptyList<String>(), result.dropped)
    }

    private fun dropped(label: String, value: JSONObject, reported: List<String> = listOf("birthday-one")) {
        val result = accept(value)
        assertEquals(label, emptyList<BirthdayRuleRow>(), result.rows)
        assertEquals(label, reported, result.dropped)
    }

    @Test fun readsAValidPublish() {
        assertEquals(
            BirthdayPublish(1, BirthdayReminderRules(true, "09:00", true, true, 5, listOf(BirthdayRuleRow("birthday-one", "妈妈", 3, 5, false))), emptyList()),
            BirthdayPolicy.readPublish(wire(payload())),
        )
    }

    @Test fun sequenceIsAPositiveSafeInteger() {
        accepts("1", payload(sequence = 1))
        accepts("the largest safe integer", payload(sequence = BirthdayPolicy.MAX_SEQUENCE))
        assertEquals(BirthdayPolicy.MAX_SEQUENCE, BirthdayPolicy.readPublish(wire(payload(sequence = BirthdayPolicy.MAX_SEQUENCE))).sequence)
        listOf<Any>(0, -1, BirthdayPolicy.MAX_SEQUENCE + 1, "1", 1.5, true, JSONObject.NULL).forEach { refuses("sequence $it", payload(sequence = it)) }
        refusesText("an integral decimal", payload().toString().replace("\"sequence\":1", "\"sequence\":1.0"))
    }

    @Test fun payloadAndRulesHoldExactlyTheirKeys() {
        refuses("an extra payload key", payload().put("projection", JSONObject()))
        refuses("no rules", JSONObject().put("sequence", 1))
        refuses("no sequence", JSONObject().put("rules", rulesOf()))
        refuses("rules as text", payload().put("rules", rulesOf().toString()))
        refuses("rules as a list", payload().put("rules", JSONArray()))
        listOf("version", "enabled", "dailyTime", "dayBefore", "weekBefore", "wishLeadMinutes", "birthdays").forEach { key ->
            refuses("no $key", payload(rulesOf().apply { remove(key) }))
        }
        refuses("an extra rules key", payload(rulesOf().put("wish", "生日快乐")))
    }

    @Test fun versionAndSwitchesAreTyped() {
        listOf<Any>(0, 2, "1", 1.5, true).forEach { refuses("version $it", payload(rulesOf().put("version", it))) }
        listOf("enabled", "dayBefore", "weekBefore").forEach { key ->
            accepts("$key false", payload(rulesOf().put(key, false)))
            listOf<Any>("true", 1, JSONObject.NULL).forEach { refuses("$key $it", payload(rulesOf().put(key, it))) }
        }
    }

    @Test fun dailyTimeRunsFromMidnightToOneMinuteBefore() {
        listOf("00:00", "23:59", "09:00").forEach { accepts(it, payload(rulesOf().put("dailyTime", it))) }
        listOf<Any>("24:00", "23:60", "9:00", "09:0", "09:00:00", " 09:00", "０９:００", "09-00", 540, JSONObject.NULL)
            .forEach { refuses("dailyTime $it", payload(rulesOf().put("dailyTime", it))) }
    }

    @Test fun wishLeadIsOneToSixtyMinutes() {
        listOf(1, 60).forEach { accepts("$it", payload(rulesOf().put("wishLeadMinutes", it))) }
        listOf<Any>(0, 61, -5, 5.5, "5", JSONObject.NULL).forEach { refuses("wishLeadMinutes $it", payload(rulesOf().put("wishLeadMinutes", it))) }
    }

    @Test fun birthdaysIsAListOfAtMostOneThousandRows() {
        accepts("no rows", payload(rulesOf(emptyList())))
        accepts("1000 rows", payload(rulesOf(List(BirthdayRules.RULES_MAX_ROWS) { row(id = "r$it") })))
        refuses("1001 rows", payload(rulesOf(List(BirthdayRules.RULES_MAX_ROWS + 1) { row(id = "r$it") })))
        listOf<Any>("none", JSONObject(), JSONObject.NULL).forEach { refuses("birthdays $it", payload(rulesOf().put("birthdays", it))) }
    }

    @Test fun theEnvelopeNeverFailsForABadRow() {
        val bad = listOf<Any>(JSONObject.NULL, "birthday-two", 7, JSONArray(), JSONObject(), row(name = ""), row(id = "birthday-two", month = 13))
        accepts("bad rows", payload(rulesOf(bad)))
        accepts("1000 bad rows", payload(rulesOf(List(BirthdayRules.RULES_MAX_ROWS) { row(id = "r$it", day = 32) })))
        assertEquals(
            BirthdayPublish(1, BirthdayReminderRules(true, "09:00", true, true, 5, emptyList()), listOf("birthday-one", "birthday-two")),
            BirthdayPolicy.readPublish(wire(payload(rulesOf(bad)))),
        )
    }

    @Test fun rowIdsFollowTheSyncIdRule() {
        kept("100 characters", row(id = "a".repeat(100)))
        kept("letters, digits, _ and -", row(id = "Az09_-"))
        dropped("101 characters", row(id = "a".repeat(101)), listOf("a".repeat(101)))
        // The bridge allows 128 for its own request ids; a birthday id stays within 100.
        dropped("128 characters", row(id = "a".repeat(128)), listOf("a".repeat(128)))
        listOf("", "birthday one", "生日", "birthday.one", "birthday|one").forEach { dropped("id '$it'", row(id = it), listOf(it)) }
        dropped("a number", row(id = 7), emptyList())
    }

    @Test fun namesFollowTheWebRules() {
        kept("40 UTF-16 units", row(name = "林".repeat(40)))
        kept("20 emoji are 40 units", row(name = "🎂".repeat(20)))
        kept("spaces are kept", row(name = " Alex "))
        kept("a no-break space inside", row(name = "妈 妈"))
        assertEquals(" Alex ", accept(row(name = " Alex ")).rows.single().name)
        dropped("41 UTF-16 units", row(name = "林".repeat(41)))
        dropped("20 emoji and a letter", row(name = "🎂".repeat(20) + "A"))
        listOf("", "   ", "　", " ", "﻿", " ", "  ", "   ").forEach {
            dropped("blank '${it.map { char -> char.code }}'", row(name = it))
        }
        listOf("\u0000", "妈\u001F", "妈\n妈", "妈\t", "\u007F", "妈\u0080", "妈\u009F").forEach {
            dropped("control '${it.map { char -> char.code }}'", row(name = it))
        }
        listOf<Any>(5, true, JSONObject.NULL, JSONArray()).forEach { dropped("name $it", row(name = it)) }
    }

    @Test fun monthAndDayFormARealBirthday() {
        listOf(1 to 1, 12 to 31, 2 to 29, 4 to 30, 1 to 31).forEach { (month, day) -> kept("$month-$day", row(month = month, day = day)) }
        listOf(0 to 5, 13 to 5, 2 to 30, 4 to 31, 3 to 0, 3 to 32, -1 to 5).forEach { (month, day) -> dropped("$month-$day", row(month = month, day = day)) }
        // 2^32 + 3 would wrap to 3 as a 32-bit number.
        dropped("a month past 32 bits", row(month = 4_294_967_299L))
        dropped("a day past 32 bits", row(day = 4_294_967_301L))
        listOf<Any>("3", 3.5, true, JSONObject.NULL).forEach { dropped("month $it", row(month = it)) }
        listOf<Any>("5", 5.5, JSONObject.NULL).forEach { dropped("day $it", row(day = it)) }
    }

    @Test fun wishReminderIsABoolean() {
        kept("true", row(wishReminder = true))
        kept("false", row(wishReminder = false))
        listOf<Any>("true", 1, JSONObject.NULL).forEach { dropped("wishReminder $it", row(wishReminder = it)) }
    }

    @Test fun rowsHoldExactlyTheirKeys() {
        dropped("an extra key", row().put("wish", "生日快乐"))
        dropped("the birth year", row().put("birthYear", 1990))
        listOf("name", "month", "day", "wishReminder").forEach { key -> dropped("no $key", row().apply { remove(key) }) }
        dropped("no id", row().apply { remove("id") }, emptyList())
    }

    @Test fun aRepeatedIdKeepsItsFirstValidRowAndIsReportedOnce() {
        val result = accept(
            row(name = ""),
            row(name = "妈妈"),
            row(name = "小林", month = 4, day = 1, wishReminder = true),
            row(id = "birthday-two", month = 13),
            row(id = "birthday-two", name = ""),
            row(id = "birthday-three", name = "Alex"),
            row(id = "birthday-three", name = "Alex"),
        )
        assertEquals(listOf(BirthdayRuleRow("birthday-one", "妈妈", 3, 5, false), BirthdayRuleRow("birthday-three", "Alex", 3, 5, false)), result.rows)
        assertEquals(listOf("birthday-two"), result.dropped)
    }

    @Test fun droppedIdsKeepInputOrderAndRowsWithoutAStringIdGoSilently() {
        val result = accept(row(id = "z", day = 0), JSONObject.NULL, row(id = "a", day = 0), "birthday-one", 7, row(id = 9), row(id = "m", day = 0))
        assertEquals(emptyList<BirthdayRuleRow>(), result.rows)
        assertEquals(listOf("z", "a", "m"), result.dropped)
    }

    @Test fun atMostOneThousandRowsAreKept() {
        val rows = List(BirthdayRules.RULES_MAX_ROWS + 1) { row(id = "r${it.toString().padStart(4, '0')}") }
        val result = BirthdayPolicy.acceptRows(JSONArray(rows))
        assertEquals(BirthdayRules.RULES_MAX_ROWS, result.rows.size)
        assertEquals("r0999", result.rows.last().id)
        assertEquals(listOf("r1000"), result.dropped)
    }

    @Test fun aKeptPublishReadsBackUnchanged() {
        val publish = BirthdayPolicy.readPublish(
            wire(
                payload(
                    rulesOf(listOf(row(), row(id = "birthday-two", name = "🎂 Alex", month = 2, day = 29, wishReminder = true)))
                        .put("enabled", false).put("dailyTime", "23:30").put("wishLeadMinutes", 60),
                    sequence = 42,
                ),
            ),
        )
        assertEquals(2, publish.rules.birthdays.size)
        assertEquals(publish, BirthdayPolicy.readPublish(wire(BirthdayPolicy.publishJson(publish))))
        assertEquals(publish, BirthdayPolicy.readPublish(BirthdayPolicy.publishJson(publish)))
    }
}
