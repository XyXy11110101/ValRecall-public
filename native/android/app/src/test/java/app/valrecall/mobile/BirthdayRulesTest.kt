package app.valrecall.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Replays the birthday vectors shared with the web app (src/models/birthday-vectors.json) against
 * the Kotlin rules, failing with the case name. Every list runs except sanitizeBudget: its sizes are
 * the UTF-8 bytes of the JSON text the web app builds before it sends, a budget the phone never
 * applies. The sanitize list runs through BirthdayPolicy, the phone's own check of a publish.
 */
class BirthdayRulesTest {
    private val vectors = JSONObject(
        File(System.getProperty("valrecall.birthdayVectors") ?: "../../../src/models/birthday-vectors.json").readText(),
    )
    private val emptyState = BirthdayReminderState(null, emptyMap(), emptyList())
    private val both = BirthdayNotifyFlags(daily = true, wish = true)

    private fun objects(array: JSONArray): List<JSONObject> = (0 until array.length()).map { array.getJSONObject(it) }
    private fun strings(array: JSONArray): List<String> = (0 until array.length()).map { array.getString(it) }
    private fun cases(section: String): List<JSONObject> = objects(vectors.getJSONArray(section)).also { list ->
        assertTrue(section, list.isNotEmpty())
    }

    private fun readRules(json: JSONObject): BirthdayReminderRules {
        assertEquals(BirthdayRules.RULES_VERSION, json.getInt("version"))
        return BirthdayReminderRules(
            enabled = json.getBoolean("enabled"),
            dailyTime = json.getString("dailyTime"),
            dayBefore = json.getBoolean("dayBefore"),
            weekBefore = json.getBoolean("weekBefore"),
            wishLeadMinutes = json.getInt("wishLeadMinutes"),
            birthdays = objects(json.getJSONArray("birthdays")).map { row ->
                BirthdayRuleRow(row.getString("id"), row.getString("name"), row.getInt("month"), row.getInt("day"), row.getBoolean("wishReminder"))
            },
        )
    }

    /** Taken as written, without normalising, so the rules see exactly what the vector holds. */
    private fun readState(json: JSONObject): BirthdayReminderState {
        assertEquals(BirthdayRules.STATE_VERSION, json.getInt("version"))
        val milestones = json.getJSONObject("milestones")
        return BirthdayReminderState(
            lastEvaluationDate = if (json.isNull("lastEvaluationDate")) null else json.getString("lastEvaluationDate"),
            milestones = milestones.keys().asSequence().associateWith { milestones.getInt(it) },
            wishes = strings(json.getJSONArray("wishes")),
        )
    }

    private fun readFlags(json: JSONObject) = BirthdayNotifyFlags(json.getBoolean("daily"), json.getBoolean("wish"))
    private fun readMoment(json: JSONObject) = BirthdayMoment(json.getString("date"), json.getInt("minuteOfDay"))

    private fun readEvaluation(json: JSONObject) = BirthdayReminderEvaluation(
        state = readState(json.getJSONObject("state")),
        milestone = if (json.isNull("milestone")) null else json.getJSONObject("milestone").let {
            BirthdayMilestoneNotice(it.getString("title"), it.getString("message"), strings(it.getJSONArray("birthdayIds")))
        },
        wishes = objects(json.getJSONArray("wishes")).map {
            BirthdayWishNotice(it.getString("birthdayId"), it.getString("date"), it.getString("title"), it.getString("message"))
        },
    )

    private fun replay(section: String) {
        cases(section).forEach { vector ->
            val name = vector.getString("case")
            var rules = readRules(vector.getJSONObject("rules"))
            var state = readState(vector.getJSONObject("state"))
            objects(vector.getJSONArray("steps")).forEachIndexed { index, step ->
                if (step.has("rules")) rules = readRules(step.getJSONObject("rules"))
                val result = BirthdayRules.evaluate(
                    rules = rules,
                    state = state,
                    today = step.getString("today"),
                    minuteOfDay = step.getInt("minuteOfDay"),
                    canNotify = readFlags(step.getJSONObject("canNotify")),
                    housekeeping = step.optBoolean("housekeeping", false),
                )
                assertEquals("$name, step ${index + 1}", readEvaluation(step.getJSONObject("expected")), result)
                state = result.state
            }
        }
    }

    @Test fun vectorsCarryThisVersionAndNoListThisTestSkipsUnseen() {
        assertEquals(vectors.getInt("version"), BirthdayRules.VECTORS_VERSION)
        // A new list must be replayed here, or skipped here on purpose.
        assertEquals(
            setOf("version", "about", "occurrence", "evaluate", "wish", "wakes", "text", "widgetLine", "sanitize", "sanitizeBudget"),
            vectors.keys().asSequence().toSet(),
        )
        cases("sanitizeBudget").forEach { assertTrue(it.getString("case"), it.getJSONObject("options").has("maxBytes")) }
    }

    @Test fun replaysOccurrences() {
        cases("occurrence").forEach { vector ->
            val expected = vector.getJSONObject("expected")
            assertEquals(
                vector.getString("case"),
                BirthdayOccurrence(expected.getString("date"), expected.getInt("daysUntil")),
                BirthdayRules.nextOccurrence(vector.getInt("month"), vector.getInt("day"), vector.getString("today")),
            )
        }
    }

    @Test fun replaysMilestoneEvaluationsStepByStep() {
        replay("evaluate")
    }

    @Test fun replaysWishEvaluationsStepByStep() {
        replay("wish")
    }

    @Test fun replaysWakeTimes() {
        cases("wakes").forEach { vector ->
            val expected = vector.getJSONObject("expected")
            val canNotify = if (vector.has("canNotify")) readFlags(vector.getJSONObject("canNotify")) else null
            assertEquals(
                vector.getString("case"),
                BirthdayWakes(
                    readMoment(expected.getJSONObject("daily")),
                    if (expected.isNull("wish")) null else readMoment(expected.getJSONObject("wish")),
                ),
                BirthdayRules.nextWakes(
                    readRules(vector.getJSONObject("rules")),
                    readState(vector.getJSONObject("state")),
                    vector.getString("today"),
                    vector.getInt("minuteOfDay"),
                    canNotify,
                ),
            )
        }
    }

    @Test fun replaysNotificationText() {
        cases("text").forEach { vector ->
            val name = vector.getString("case")
            val actual = when (val kind = vector.getString("kind")) {
                "milestone" -> BirthdayRules.milestoneMessage(
                    objects(vector.getJSONArray("items")).map { BirthdayMilestoneItem(it.getString("id"), it.getString("name"), it.getInt("daysUntil")) },
                )
                "wish" -> BirthdayRules.wishMessage(vector.getString("name"), vector.getInt("daysUntil"), vector.getInt("minuteOfDay"))
                "truncate" -> BirthdayRules.truncateCodePoints(vector.getString("text"), vector.getInt("max"))
                else -> throw AssertionError("$name: unknown kind $kind")
            }
            assertEquals(name, vector.getString("expected"), actual)
        }
    }

    @Test fun replaysWidgetLines() {
        cases("widgetLine").forEach { vector ->
            val expected = if (vector.isNull("expected")) null else vector.getString("expected")
            assertEquals(vector.getString("case"), expected, BirthdayRules.widgetLine(readRules(vector.getJSONObject("rules")), vector.getString("today")))
        }
    }

    @Test fun replaysPublishSanitisingThroughThePolicy() {
        val settingKeys = listOf("version", "enabled", "dailyTime", "dayBefore", "weekBefore", "wishLeadMinutes")
        var accepted = 0
        var refused = 0
        cases("sanitize").forEach { vector ->
            val name = vector.getString("case")
            assertFalse(name, vector.optJSONObject("options")?.has("maxBytes") == true)
            val input = vector.getJSONObject("rules")
            val expected = vector.getJSONObject("expected")
            val expectedRules = expected.getJSONObject("rules")
            val inputRows = (input.opt("birthdays") as? JSONArray)?.let { JSONArray(it.toString()) } ?: JSONArray()
            val expectedRows = JSONArray(expectedRules.getJSONArray("birthdays").toString())
            vector.optJSONObject("repeatRow")?.let { repeat ->
                val generated = (0 until repeat.getInt("count")).map { index ->
                    JSONObject(repeat.getJSONObject("row").toString())
                        .put("id", repeat.getString("idPrefix") + index.toString().padStart(repeat.getInt("idDigits"), '0'))
                }
                generated.forEach { inputRows.put(it) }
                generated.take(expected.getInt("keptRepeatedRows")).forEach { expectedRows.put(it) }
            }
            val wanted = readRules(JSONObject(expectedRules.toString()).put("birthdays", expectedRows))
            val dropped = strings(expected.getJSONArray("dropped"))

            // Row by row, every case: the same rows kept and the same ids reported.
            val rows = BirthdayPolicy.acceptRows(JSONArray(inputRows.toString()))
            assertEquals("$name: rows", wanted.birthdays, rows.rows)
            assertEquals("$name: dropped", dropped, rows.dropped)

            // The envelope takes what the web app sends as it is, and refuses what it would repair.
            val sent = JSONObject(input.toString())
            if (input.opt("birthdays") is JSONArray) sent.put("birthdays", inputRows)
            val payload = JSONObject(JSONObject().put("sequence", 1).put("rules", sent).toString())
            val repaired = settingKeys.any { input.opt(it) != expectedRules.opt(it) } ||
                input.opt("birthdays") !is JSONArray || inputRows.length() > BirthdayRules.RULES_MAX_ROWS
            if (repaired) {
                refused += 1
                assertThrows(name, IllegalArgumentException::class.java) { BirthdayPolicy.readPublish(payload) }
            } else {
                accepted += 1
                assertEquals(name, BirthdayPublish(1, wanted, dropped), BirthdayPolicy.readPublish(payload))
            }
        }
        assertTrue(accepted > 0 && refused > 0)
    }

    @Test fun refusesAnInvalidDayOrMinute() {
        val rules = BirthdayReminderRules(true, "09:00", true, true, 5, emptyList())
        listOf("2026-11-31" to 0, "2026-11-14" to 1440, "2026-11-14" to -1, "0000-01-01" to 0, "2026-1-14" to 0).forEach { (today, minute) ->
            assertThrows("$today $minute", IllegalArgumentException::class.java) { BirthdayRules.evaluate(rules, emptyState, today, minute, both) }
            assertThrows("$today $minute", IllegalArgumentException::class.java) { BirthdayRules.nextWakes(rules, emptyState, today, minute) }
        }
        assertThrows(IllegalArgumentException::class.java) { BirthdayRules.widgetLine(rules, "2026-02-29") }
        assertThrows(IllegalArgumentException::class.java) { BirthdayRules.truncateCodePoints("妈妈", -1) }
    }

    @Test fun switchedOffRulesReturnTheGivenStateItself() {
        val rules = BirthdayReminderRules(false, "09:00", true, true, 5, emptyList())
        val state = BirthdayReminderState("2026-11-31", mapOf("bad" to 3), listOf("bad"))
        assertSame(state, BirthdayRules.evaluate(rules, state, "2026-11-14", 600, both).state)
    }

    @Test fun readsAStoredStateEntryByEntry() {
        listOf(null, "state", 7, JSONArray(), JSONObject(), JSONObject().put("milestones", JSONArray()).put("wishes", JSONObject()))
            .forEach { assertEquals("$it", emptyState, BirthdayRules.normalizeState(it)) }
        val stored = JSONObject(
            """{"version":1,"lastEvaluationDate":"2026-11-31","milestones":{"birthday-one|2026-11-14":0,""" +
                """"birthday-two|2026-11-15":7,"bad":1,"birthday-three|2026-02-30":1,"birthday-four|2026-11-14":3,""" +
                """"birthday-five|2026-11-14":"1","a|b|c":0,"birthday six|2026-11-14":1,"birthday-seven|2026-11-14":1.5},""" +
                """"wishes":["birthday-one|2026-11-14",7,"bad","birthday-one|2026-11-14","x|2026-1-1",null]}""",
        )
        assertEquals(
            BirthdayReminderState(null, mapOf("birthday-one|2026-11-14" to 0, "birthday-two|2026-11-15" to 7), listOf("birthday-one|2026-11-14")),
            BirthdayRules.normalizeState(stored),
        )
        // There is only one version, so it is not checked.
        assertEquals("2026-11-14", BirthdayRules.normalizeState(JSONObject().put("version", 9).put("lastEvaluationDate", "2026-11-14")).lastEvaluationDate)
    }

    @Test fun keepsAtMost2000MarkersOfEachKindAndDropsTheOldestDatesFirst() {
        val keys = (0..2000).map { "birthday-$it|${BirthdayRules.addDays("2020-01-01", 2000 - it)}" }
        val milestones = JSONObject()
        keys.forEach { milestones.put(it, 7) }
        val state = BirthdayRules.normalizeState(JSONObject().put("milestones", milestones).put("wishes", JSONArray(keys)))
        assertEquals(BirthdayRules.MAX_REMINDER_MILESTONES, state.milestones.size)
        assertEquals(BirthdayRules.MAX_REMINDER_WISHES, state.wishes.size)
        // The last key holds the oldest date.
        assertFalse(keys[2000] in state.milestones)
        assertFalse(keys[2000] in state.wishes)
        assertEquals(keys[1999], state.wishes.first())
        assertEquals(keys[0], state.wishes.last())
    }

    @Test fun aStoredStateReadsBackUnchanged() {
        val state = BirthdayReminderState(
            "2026-11-14",
            mapOf("birthday-one|2026-11-21" to 7, "birthday-two|2026-11-15" to 1),
            listOf("birthday-two|2026-11-15", "birthday-one|2026-11-21"),
        )
        val stored = BirthdayRules.stateJson(state)
        assertEquals(BirthdayRules.STATE_VERSION, stored.getInt("version"))
        assertEquals(state, BirthdayRules.normalizeState(JSONObject(stored.toString())))
        assertEquals(emptyState, BirthdayRules.normalizeState(JSONObject(BirthdayRules.stateJson(emptyState).toString())))
    }

    @Test fun calendarHelpersMatchTheWebApp() {
        assertEquals("2027-01-01", BirthdayRules.addDays("2026-12-31", 1))
        assertEquals("2028-02-29", BirthdayRules.addDays("2028-02-28", 1))
        assertEquals("0001-01-01", BirthdayRules.addDays("0001-01-02", -1))
        assertEquals(366, BirthdayRules.calendarDaysBetween("2028-01-01", "2029-01-01"))
        assertEquals(-1, BirthdayRules.calendarDaysBetween("2026-11-15", "2026-11-14"))
        assertEquals("2100-02-28", BirthdayRules.occurrenceInYear(2, 29, 2100))
        assertEquals("2000-02-29", BirthdayRules.occurrenceInYear(2, 29, 2000))
        assertThrows(IllegalArgumentException::class.java) { BirthdayRules.occurrenceInYear(2, 30, 2028) }
        assertThrows(IllegalArgumentException::class.java) { BirthdayRules.occurrenceInYear(1, 1, 10000) }
        assertThrows(IllegalArgumentException::class.java) { BirthdayRules.nextOccurrence(1, 1, "9999-12-31") }
        listOf("2026-11-14", "2028-02-29", "0001-01-01", "9999-12-31").forEach { assertTrue(it, BirthdayRules.isLocalDateKey(it)) }
        listOf("2026-02-29", "2026-11-31", "0000-01-01", "2026-1-14", "+2026-11-14", "２０２６-11-14", 20261114, null)
            .forEach { assertFalse("$it", BirthdayRules.isLocalDateKey(it)) }
        assertEquals("birthday-one|2026-11-15", BirthdayRules.reminderKey("birthday-one", "2026-11-15"))
    }
}
