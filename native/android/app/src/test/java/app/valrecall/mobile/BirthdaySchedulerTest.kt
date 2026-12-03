package app.valrecall.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.nio.file.Files
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import javax.xml.parsers.DocumentBuilderFactory

class BirthdaySchedulerTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private fun at(text: String): ZonedDateTime = LocalDateTime.parse(text).atZone(zone)
    private fun millis(text: String): Long = at(text).toInstant().toEpochMilli()

    private val mom = BirthdayRuleRow("birthday-one", "妈妈", 11, 16, wishReminder = true)
    private val lin = BirthdayRuleRow("birthday-two", "小林", 11, 22, wishReminder = false)
    private fun rules(vararg rows: BirthdayRuleRow, enabled: Boolean = true, dailyTime: String = "09:00") =
        BirthdayReminderRules(enabled, dailyTime, dayBefore = true, weekBefore = true, wishLeadMinutes = 5, birthdays = rows.toList())

    private class FakeFiles(var rules: StoredRules, private val log: MutableList<String>) : BirthdayFiles {
        var state: StoredState = StoredState.Missing
        var failWrite = false
        override fun readRules() = rules
        override fun readState() = state
        override fun writeState(state: BirthdayReminderState) {
            if (failWrite) throw IOException("disk full")
            log.add("save")
            this.state = StoredState.Found(state)
        }
    }

    private class FakeAlarms : BirthdayAlarms {
        var daily: Long? = null
        var wish: Long? = null
        override fun setWish(atMillis: Long) { wish = atMillis }
        override fun setDaily(atMillis: Long) { daily = atMillis }
        override fun cancelWish() { wish = null }
        override fun cancelDaily() { daily = null }
    }

    private class FakeNotices(private val log: MutableList<String>) : BirthdayNotices {
        var flags = BirthdayNotifyFlags(daily = true, wish = true)
        var failMilestone = false
        val wishAttempts = mutableListOf<String>()
        var rejectWish: (String) -> Boolean = { false }
        var cancelled = 0
        override fun canNotify() = flags
        override fun postMilestone(notice: BirthdayMilestoneNotice) {
            if (failMilestone) throw IllegalStateException("blocked")
            log.add("milestone:${notice.message}")
        }
        override fun postWish(notice: BirthdayWishNotice) {
            wishAttempts += notice.birthdayId
            if (rejectWish(notice.birthdayId)) throw IllegalStateException("send failed")
            log.add("wish:${notice.birthdayId}:${notice.message}")
        }
        override fun cancelAll() { cancelled += 1 }
    }

    private class FakeDevice : BirthdayDevice {
        var receiver: Boolean? = null
        var refreshes = 0
        override fun setReceiverEnabled(enabled: Boolean) { receiver = enabled }
        override fun refreshWidget() { refreshes += 1 }
    }

    private inner class Phone(rules: StoredRules) {
        val log = mutableListOf<String>()
        var now: ZonedDateTime = at("2026-11-15T09:00")
        val files = FakeFiles(rules, log)
        val alarms = FakeAlarms()
        val notices = FakeNotices(log)
        val device = FakeDevice()
        private val scheduler = BirthdayScheduler({ now }, files, alarms, notices, device) {}

        fun run(time: String, trigger: BirthdayTrigger = BirthdayTrigger.APP_START): List<String> {
            now = at(time)
            log.clear()
            scheduler.evaluateAndSchedule(trigger)
            return log.toList()
        }
    }

    @Test fun savesTheStateBeforePostingAndSetsBothWakes() {
        val phone = Phone(StoredRules.Found(rules(mom, lin)))
        assertEquals(listOf("save", "milestone:明天是妈妈的生日，7 天后是小林的生日。"), phone.run("2026-11-15T09:00"))
        assertEquals(millis("2026-11-16T00:01"), phone.alarms.daily)
        assertEquals(millis("2026-11-15T23:55"), phone.alarms.wish)
        assertEquals(true, phone.device.receiver)
        assertEquals(1, phone.device.refreshes)
        assertEquals(listOf("save", "wish:birthday-one:还有 5 分钟就是妈妈的生日。"), phone.run("2026-11-15T23:55", BirthdayTrigger.WISH_WAKE))
        assertEquals(millis("2027-11-15T23:55"), phone.alarms.wish)
    }

    @Test fun onlyTheFailedWishIsRetriedOnceAfterTheOtherWishes() {
        val phone = Phone(StoredRules.Found(rules(mom, lin.copy(day = mom.day, wishReminder = true))))
        phone.notices.rejectWish = { id -> id == mom.id && phone.notices.wishAttempts.size == 1 }
        phone.run("2026-11-15T23:55", BirthdayTrigger.WISH_WAKE)
        assertEquals(2, phone.log.count { it.startsWith("wish:") })
        phone.run("2026-11-15T23:56")
        assertEquals(listOf(mom.id, lin.id, mom.id), phone.notices.wishAttempts)
    }

    @Test fun aSecondFailureStopsEvenAfterAnotherWake() {
        val phone = Phone(StoredRules.Found(rules(mom)))
        phone.notices.rejectWish = { true }
        phone.run("2026-11-15T23:55", BirthdayTrigger.WISH_WAKE)
        phone.run("2026-11-15T23:56")
        assertEquals(listOf(mom.id, mom.id), phone.notices.wishAttempts)
    }

    @Test fun aWishChannelBlockedSinceTheFirstAttemptIsNotRetried() {
        val phone = Phone(StoredRules.Found(rules(mom)))
        phone.notices.rejectWish = {
            phone.notices.flags = BirthdayNotifyFlags(daily = true, wish = false)
            true
        }
        phone.run("2026-11-15T23:55", BirthdayTrigger.WISH_WAKE)
        assertEquals(listOf(mom.id), phone.notices.wishAttempts)
    }

    @Test fun disablingBirthdayRulesPreventsARetry() {
        val phone = Phone(StoredRules.Found(rules(mom)))
        phone.notices.rejectWish = {
            phone.files.rules = StoredRules.Found(rules(mom, enabled = false))
            true
        }
        phone.run("2026-11-15T23:55", BirthdayTrigger.WISH_WAKE)
        assertEquals(listOf(mom.id), phone.notices.wishAttempts)
    }

    @Test fun aFailedPostDoesNotStopTheOthers() {
        val phone = Phone(StoredRules.Found(rules(mom, lin)))
        phone.files.state = StoredState.Found(BirthdayReminderState("2026-11-14", emptyMap(), emptyList()))
        phone.notices.failMilestone = true
        // A missed slot catches up at once; the wish on the day leaves 妈妈 out of the milestone line.
        assertEquals(listOf("save", "wish:birthday-one:今天是妈妈的生日。"), phone.run("2026-11-16T00:30", BirthdayTrigger.SYSTEM_CHANGE))
        assertEquals(millis("2026-11-16T09:00"), phone.alarms.daily)
    }

    @Test fun aStateThatCannotBeSavedPostsNothingAndNeverWakesAtOnce() {
        val phone = Phone(StoredRules.Found(rules(mom)))
        phone.run("2026-11-15T09:00")
        phone.files.failWrite = true
        assertEquals(emptyList<String>(), phone.run("2026-11-15T23:55", BirthdayTrigger.WISH_WAKE))
        // Not "now" again: the wish waits for next year's moment, and 00:01 tries it once more.
        assertEquals(millis("2027-11-15T23:55"), phone.alarms.wish)
        assertEquals(millis("2026-11-16T00:01"), phone.alarms.daily)
        phone.files.failWrite = false
        assertEquals(listOf("save", "wish:birthday-one:今天是妈妈的生日。"), phone.run("2026-11-16T00:01", BirthdayTrigger.DAILY_WAKE))
        assertEquals(millis("2026-11-16T09:00"), phone.alarms.daily)
    }

    @Test fun anEvaluationThatThrowsStillSetsTheDailyWake() {
        val phone = Phone(StoredRules.Found(rules(mom, dailyTime = "99:99")))
        assertEquals(emptyList<String>(), phone.run("2026-11-15T10:00"))
        assertEquals(millis("2026-11-16T00:01"), phone.alarms.daily)
        assertEquals(1, phone.device.refreshes)
    }

    @Test fun anUnreadableStateSendsNothingTwice() {
        val phone = Phone(StoredRules.Found(rules(mom, lin)))
        assertEquals(2, phone.run("2026-11-15T09:00").size)
        phone.files.state = StoredState.Unreadable
        assertEquals(listOf("save"), phone.run("2026-11-15T09:30"))
        assertEquals(listOf("save", "wish:birthday-one:还有 5 分钟就是妈妈的生日。"), phone.run("2026-11-15T23:55", BirthdayTrigger.WISH_WAKE))
        phone.files.state = StoredState.Unreadable
        assertEquals(listOf("save"), phone.run("2026-11-15T23:57", BirthdayTrigger.SYSTEM_CHANGE))
        // The rebuilt state counts the wish as sent, so the 00:01 wake does not repeat it.
        assertEquals(listOf("save"), phone.run("2026-11-16T00:01", BirthdayTrigger.DAILY_WAKE))
        assertEquals(listOf("save", "milestone:今天是妈妈的生日。"), phone.run("2026-11-16T09:00", BirthdayTrigger.DAILY_WAKE))
    }

    @Test fun aBlockedChannelConsumesNoMarker() {
        val phone = Phone(StoredRules.Found(rules(mom)))
        phone.notices.flags = BirthdayNotifyFlags(daily = false, wish = true)
        assertEquals(listOf("save"), phone.run("2026-11-15T09:00", BirthdayTrigger.DAILY_WAKE))
        phone.notices.flags = BirthdayNotifyFlags(daily = true, wish = false)
        assertEquals(listOf("save", "milestone:明天是妈妈的生日。"), phone.run("2026-11-15T10:00", BirthdayTrigger.PERMISSION_GRANT))
        assertEquals(listOf("save"), phone.run("2026-11-15T23:56", BirthdayTrigger.WISH_WAKE))
        val state = (phone.files.state as StoredState.Found).state
        assertEquals(emptyList<String>(), state.wishes)
        // A passed moment on a blocked channel is not woken for again until next year.
        assertEquals(millis("2027-11-15T23:55"), phone.alarms.wish)
        phone.notices.flags = BirthdayNotifyFlags(daily = true, wish = true)
        assertEquals(listOf("save", "wish:birthday-one:还有 2 分钟就是妈妈的生日。"), phone.run("2026-11-15T23:58", BirthdayTrigger.PERMISSION_GRANT))
    }

    @Test fun switchedOffOrMissingRulesCancelEverything() {
        listOf(StoredRules.Found(rules(mom, enabled = false)), StoredRules.Missing).forEach { stored ->
            val phone = Phone(StoredRules.Found(rules(mom)))
            phone.run("2026-11-15T09:00")
            assertNotNull(phone.alarms.daily)
            assertNotNull(phone.alarms.wish)
            phone.files.rules = stored
            assertEquals(emptyList<String>(), phone.run("2026-11-15T09:05", BirthdayTrigger.PUBLISH))
            assertNull(phone.alarms.daily)
            assertNull(phone.alarms.wish)
            assertEquals(1, phone.notices.cancelled)
            assertEquals(false, phone.device.receiver)
            assertEquals(2, phone.device.refreshes)
        }
    }

    @Test fun anEmptyListWithTheSwitchOnStillRunsTheDailyCheck() {
        val phone = Phone(StoredRules.Found(rules()))
        // Switched on before any birthday is added: the check runs, so today counts as checked.
        assertEquals(listOf("save"), phone.run("2026-11-15T09:00", BirthdayTrigger.PUBLISH))
        assertEquals(true, phone.device.receiver)
        assertEquals(millis("2026-11-16T00:01"), phone.alarms.daily)
        assertNull(phone.alarms.wish)
        assertEquals(0, phone.notices.cancelled)
        // 小林 is added at 15:00, after today's check: nothing today, as on the desktop.
        phone.files.rules = StoredRules.Found(rules(BirthdayRuleRow("birthday-two", "小林", 11, 20, wishReminder = false)))
        assertEquals(listOf("save"), phone.run("2026-11-15T15:00", BirthdayTrigger.PUBLISH))
        assertEquals(listOf("save"), phone.run("2026-11-16T00:01", BirthdayTrigger.DAILY_WAKE))
        assertEquals(listOf("save", "milestone:4 天后是小林的生日。"), phone.run("2026-11-16T09:00", BirthdayTrigger.DAILY_WAKE))
    }

    @Test fun unreadableRulesKeepTheDailyWakeAlreadySet() {
        BirthdayTrigger.values().forEach { trigger ->
            val phone = Phone(StoredRules.Found(rules(mom)))
            phone.run("2026-11-15T08:00")
            assertEquals(millis("2026-11-15T09:00"), phone.alarms.daily)
            phone.files.rules = StoredRules.Unreadable
            // A restart clears every alarm before the receiver runs.
            if (trigger == BirthdayTrigger.RESTART) {
                phone.alarms.cancelDaily()
                phone.alarms.cancelWish()
            }
            assertEquals(trigger.name, emptyList<String>(), phone.run("2026-11-15T08:30", trigger))
            // The daily wake that fired or was cleared comes back at 00:01; any other start leaves
            // today's 09:00 in place.
            if (trigger.leavesNoDailyWake) {
                assertEquals(trigger.name, millis("2026-11-16T00:01"), phone.alarms.daily)
            } else {
                assertEquals(trigger.name, millis("2026-11-15T09:00"), phone.alarms.daily)
            }
            val wish = if (trigger == BirthdayTrigger.RESTART) null else millis("2026-11-15T23:55")
            assertEquals(trigger.name, wish, phone.alarms.wish)
        }
        assertEquals(
            setOf(BirthdayTrigger.DAILY_WAKE, BirthdayTrigger.RESTART),
            BirthdayTrigger.values().filter { it.leavesNoDailyWake }.toSet(),
        )
    }

    @Test fun unreadableRulesPostNothingAndSetADailyWakeAfterARestart() {
        val phone = Phone(StoredRules.Unreadable)
        assertEquals(emptyList<String>(), phone.run("2026-11-15T09:00", BirthdayTrigger.RESTART))
        assertEquals(millis("2026-11-16T00:01"), phone.alarms.daily)
        assertNull(phone.alarms.wish)
        assertNull(phone.device.receiver)
        assertEquals(0, phone.notices.cancelled)
    }

    @Test fun onlyTheDailyWakeHoldsAMissedSlotUntilTheDailyTime() {
        BirthdayTrigger.values().forEach { trigger ->
            val phone = Phone(StoredRules.Found(rules(mom)))
            phone.files.state = StoredState.Found(BirthdayReminderState("2026-11-12", emptyMap(), emptyList()))
            val posted = phone.run("2026-11-15T00:01", trigger)
            if (trigger == BirthdayTrigger.DAILY_WAKE) {
                assertEquals(trigger.name, listOf("save"), posted)
                assertEquals(millis("2026-11-15T09:00"), phone.alarms.daily)
            } else assertEquals(trigger.name, listOf("save", "milestone:明天是妈妈的生日。"), posted)
        }
    }

    @Test fun actionsMapToTriggers() {
        assertEquals(BirthdayTrigger.DAILY_WAKE, BirthdayTrigger.forAction(BirthdayTrigger.ACTION_DAILY))
        assertEquals(BirthdayTrigger.WISH_WAKE, BirthdayTrigger.forAction(BirthdayTrigger.ACTION_WISH))
        assertEquals(BirthdayTrigger.RESTART, BirthdayTrigger.forAction("android.intent.action.BOOT_COMPLETED"))
        (BirthdayTrigger.SYSTEM_ACTIONS - BirthdayTrigger.ACTION_BOOT).forEach {
            assertEquals(it, BirthdayTrigger.SYSTEM_CHANGE, BirthdayTrigger.forAction(it))
        }
        listOf(null, "", "android.intent.action.SCREEN_ON", WidgetNavigation.ACTION).forEach { assertNull(BirthdayTrigger.forAction(it)) }
    }

    @Test fun theManifestDeclaresTheReceiverAndPermissions() {
        val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File("src/main/AndroidManifest.xml")).documentElement
        fun elements(parent: Element, tag: String): List<Element> =
            (0 until parent.getElementsByTagName(tag).length).map { parent.getElementsByTagName(tag).item(it) as Element }
        val permissions = elements(root, "uses-permission").associate { it.getAttribute("android:name") to it.getAttribute("android:maxSdkVersion") }
        assertEquals("", permissions["android.permission.POST_NOTIFICATIONS"])
        assertEquals("", permissions["android.permission.RECEIVE_BOOT_COMPLETED"])
        assertEquals("", permissions["android.permission.USE_EXACT_ALARM"])
        assertEquals("32", permissions["android.permission.SCHEDULE_EXACT_ALARM"])
        val receiver = elements(root, "receiver").single { it.getAttribute("android:name") == ".BirthdayReceiver" }
        assertEquals("false", receiver.getAttribute("android:exported"))
        assertEquals("false", receiver.getAttribute("android:enabled"))
        val actions = elements(receiver, "action").map { it.getAttribute("android:name") }.toSet()
        assertEquals(BirthdayTrigger.SYSTEM_ACTIONS, actions)
    }

    @Test fun wakeTimesAndTheRebuiltState() {
        val now = millis("2026-11-15T23:57")
        assertEquals(millis("2026-11-16T00:01"), BirthdaySchedule.wakeMillis(BirthdayMoment("2026-11-16", 1), zone, now))
        assertEquals(now + 60_000L, BirthdaySchedule.wakeMillis(BirthdayMoment("2026-11-15", 1435), zone, now))
        assertEquals(BirthdayMoment("2026-11-15", 1437), BirthdaySchedule.moment(at("2026-11-15T23:57:59")))
        assertThrows(IllegalArgumentException::class.java) { BirthdaySchedule.wakeMillis(BirthdayMoment("2026-11-15", 1440), zone, now) }

        val late = BirthdaySchedule.rebuiltState(rules(mom, lin), BirthdayMoment("2026-11-15", 1437))
        assertEquals("2026-11-15", late.lastEvaluationDate)
        assertEquals(mapOf("birthday-one|2026-11-16" to 1, "birthday-two|2026-11-22" to 7), late.milestones)
        assertEquals(listOf("birthday-one|2026-11-16"), late.wishes)
        assertEquals(emptyList<String>(), BirthdaySchedule.rebuiltState(rules(mom), BirthdayMoment("2026-11-15", 1430)).wishes)
    }

    @Test fun theTestMessageNamesTheNearestBirthdays() {
        assertEquals("还没有添加生日。", BirthdaySchedule.testMessage(rules(), "2026-11-15"))
        assertEquals("明天是妈妈的生日。", BirthdaySchedule.testMessage(rules(lin, mom), "2026-11-15"))
        val twin = BirthdayRuleRow("birthday-three", "Alex", 11, 16, wishReminder = false)
        assertEquals("明天是Alex、妈妈的生日。", BirthdaySchedule.testMessage(rules(mom, lin, twin), "2026-11-15"))
        assertEquals("6 天后是小林的生日。", BirthdaySchedule.testMessage(rules(lin), "2026-11-16"))
    }

    private fun facts(
        sdk: Int = 34, enabled: Boolean = true, granted: Boolean = true, asked: Boolean = false, rationale: Boolean = false,
        exact: Boolean = true, birthdays: Boolean = true, wish: Boolean = true, exempt: Boolean = false,
    ) = BirthdayNotificationFacts(sdk, enabled, granted, asked, rationale, exact, birthdays, wish, exempt)

    @Test fun permissionIsDeniedOnlyWhenTheDialogCannotAppear() {
        val policy = BirthdayNotificationPolicy
        assertEquals("granted", policy.permission(facts(sdk = 30)))
        assertEquals("denied", policy.permission(facts(sdk = 32, enabled = false)))
        assertEquals("granted", policy.permission(facts(sdk = 34)))
        assertEquals("denied", policy.permission(facts(sdk = 34, enabled = false)))
        assertEquals("default", policy.permission(facts(sdk = 34, enabled = false, granted = false)))
        assertEquals("default", policy.permission(facts(sdk = 34, enabled = false, granted = false, asked = true, rationale = true)))
        assertEquals("denied", policy.permission(facts(sdk = 34, enabled = false, granted = false, asked = true)))
        // Notifications switched on without the permission still cannot be posted on API 33+.
        assertEquals("default", policy.permission(facts(sdk = 33, granted = false)))
        assertTrue(policy.dialogCanAppear(facts(sdk = 33, granted = false)))
        assertFalse(policy.dialogCanAppear(facts(sdk = 32, enabled = false)))
        assertFalse(policy.dialogCanAppear(facts(sdk = 34, granted = false, asked = true)))
        assertFalse(policy.dialogCanAppear(facts(sdk = 34)))
    }

    @Test fun aDialogClosedWithBackLeavesTheButton() {
        val policy = BirthdayNotificationPolicy
        var asked = false
        // What the activity does with each dialog result: it remembers "asked" only for an answer.
        fun result(granted: Boolean, rationale: Boolean): BirthdayNotificationFacts {
            if (policy.dialogAnswered(granted, rationale)) asked = true
            return facts(sdk = 34, enabled = granted, granted = granted, asked = asked, rationale = rationale)
        }
        // Closed with Back: no rationale, and the dialog can still appear.
        val dismissed = result(granted = false, rationale = false)
        assertFalse(asked)
        assertEquals("default", policy.permission(dismissed))
        assertTrue(policy.dialogCanAppear(dismissed))
        // The first refusal: a rationale is due, so 开启通知 still helps.
        assertEquals("default", policy.permission(result(granted = false, rationale = true)))
        assertTrue(asked)
        // The second refusal: no rationale any more, and only system settings can help.
        val refused = result(granted = false, rationale = false)
        assertEquals("denied", policy.permission(refused))
        assertFalse(policy.dialogCanAppear(refused))
        asked = false
        assertEquals("granted", policy.permission(result(granted = true, rationale = false)))
        assertTrue(asked)
    }

    @Test fun flagsNeedThePermissionAndTheirChannel() {
        val policy = BirthdayNotificationPolicy
        assertEquals(BirthdayNotifyFlags(daily = true, wish = true), policy.flags(facts()))
        assertEquals(BirthdayNotifyFlags(daily = true, wish = false), policy.flags(facts(wish = false)))
        assertEquals(BirthdayNotifyFlags(daily = false, wish = true), policy.flags(facts(birthdays = false)))
        assertEquals(BirthdayNotifyFlags(daily = false, wish = false), policy.flags(facts(granted = false)))
        assertEquals(BirthdayNotifyFlags(daily = false, wish = false), policy.flags(facts(sdk = 30, enabled = false)))
    }

    @Test fun exactAlarmsAndHibernationDependOnTheVersion() {
        val policy = BirthdayNotificationPolicy
        assertTrue(policy.exact(facts(sdk = 30, exact = false)))
        assertFalse(policy.exact(facts(sdk = 31, exact = false)))
        assertTrue(policy.exact(facts(sdk = 34, exact = true)))
        assertFalse(policy.hibernation(facts(sdk = 30, exempt = false)))
        assertTrue(policy.hibernation(facts(sdk = 31, exempt = false)))
        assertFalse(policy.hibernation(facts(sdk = 34, exempt = true)))
    }

    @Test fun theStatusHasExactlyTheKeysThePageReads() {
        val status = JSONObject(BirthdayNotificationPolicy.status(facts(sdk = 34, granted = false, enabled = false, wish = false)).toString())
        assertEquals(setOf("channels", "exact", "hibernation", "permission"), status.keys().asSequence().toSet())
        assertEquals("default", status.get("permission"))
        assertEquals(true, status.get("exact"))
        assertEquals(true, status.get("hibernation"))
        val channels = status.getJSONObject("channels")
        assertEquals(setOf("birthdays", "wish"), channels.keys().asSequence().toSet())
        assertEquals(true, channels.get("birthdays"))
        assertEquals(false, channels.get("wish"))
    }

    private class MemoryBlob : BirthdayBlob {
        var text: String? = null
        var failRead = false
        var writes = 0
        override fun read(): String? = if (failRead) throw IOException("unreadable") else text
        override fun write(text: String) { writes += 1; this.text = text }
    }

    private fun row(id: String, name: String = "妈妈") =
        JSONObject().put("id", id).put("name", name).put("month", 11).put("day", 16).put("wishReminder", true)

    private fun publish(sequence: Long, vararg rows: JSONObject): JSONObject = JSONObject(
        JSONObject().put("sequence", sequence).put(
            "rules",
            JSONObject().put("version", 1).put("enabled", true).put("dailyTime", "09:00").put("dayBefore", true)
                .put("weekBefore", true).put("wishLeadMinutes", 5).put("birthdays", JSONArray(rows.toList())),
        ).toString(),
    )

    @Test fun aPublishIsStoredOnlyInOrderForTheCurrentSession() {
        val rulesBlob = MemoryBlob()
        val store = BirthdayFileStore(rulesBlob, MemoryBlob(), WidgetWriteOrder())
        assertFalse(store.publish("page", publish(1, row("birthday-one"))).stored)
        store.begin("page")
        val first = store.publish("page", publish(2, row("birthday-one"), row("bad id"), row("birthday-two", " ")))
        assertTrue(first.stored)
        assertEquals(listOf("bad id", "birthday-two"), first.dropped)
        assertEquals(listOf("birthday-one"), first.rules.birthdays.map { it.id })
        val reply = JSONObject(first.json().toString())
        assertEquals(setOf("dropped", "stored"), reply.keys().asSequence().toSet())
        assertEquals(1, rulesBlob.writes)
        // A stale or repeated sequence writes nothing.
        listOf(1L, 2L).forEach { assertFalse(store.publish("page", publish(it)).stored) }
        assertFalse(store.publish("other page", publish(9)).stored)
        assertEquals(1, rulesBlob.writes)
        assertEquals(StoredRules.Found(first.rules), store.readRules())
        assertTrue(store.publish("page", publish(3)).stored)
        assertEquals(emptyList<BirthdayRuleRow>(), (store.readRules() as StoredRules.Found).rules.birthdays)
        store.end("page")
        assertFalse(store.publish("page", publish(4)).stored)
        assertEquals(2, rulesBlob.writes)
    }

    @Test fun unreadableFilesAreNeverReadAsNoBirthdays() {
        val rulesBlob = MemoryBlob()
        val stateBlob = MemoryBlob()
        val store = BirthdayFileStore(rulesBlob, stateBlob, WidgetWriteOrder())
        assertSame(StoredRules.Missing, store.readRules())
        assertSame(StoredState.Missing, store.readState())
        listOf("", "not json", "[]", """{"sequence":1}""").forEach { text ->
            rulesBlob.text = text
            stateBlob.text = text.takeIf { it != """{"sequence":1}""" }
            assertSame(text, StoredRules.Unreadable, store.readRules())
            if (stateBlob.text != null) assertSame(text, StoredState.Unreadable, store.readState())
        }
        rulesBlob.failRead = true
        stateBlob.failRead = true
        assertSame(StoredRules.Unreadable, store.readRules())
        assertSame(StoredState.Unreadable, store.readState())
        stateBlob.failRead = false
        val state = BirthdayReminderState("2026-11-15", mapOf("birthday-one|2026-11-16" to 1), listOf("birthday-one|2026-11-16"))
        store.writeState(state)
        assertEquals(StoredState.Found(state), store.readState())
    }

    /** A real file read the way the store reads one, through readUnlessMissing. */
    private class FileBlob(private val file: File) : BirthdayBlob {
        override fun read(): String? = readUnlessMissing({ file.exists() }) { FileInputStream(file).use { String(it.readBytes(), Charsets.UTF_8) } }
        override fun write(text: String) = file.writeText(text, Charsets.UTF_8)
    }

    @Test fun aFileThatIsThereButCannotBeOpenedIsUnreadableNotMissing() {
        val folder = Files.createTempDirectory("birthday-files").toFile()
        try {
            val files = BirthdayFileStore(FileBlob(File(folder, "rules")), FileBlob(File(folder, "state")), WidgetWriteOrder())
            assertSame(StoredRules.Missing, files.readRules())
            assertSame(StoredState.Missing, files.readState())
            // A folder in the file's place exists but cannot be opened, which fails with the same
            // FileNotFoundException as an open that runs out of file handles.
            val blocked = File(folder, "blocked").apply { assertTrue(mkdir()) }
            assertThrows(FileNotFoundException::class.java) { FileBlob(blocked).read() }
            val store = BirthdayFileStore(FileBlob(blocked), FileBlob(blocked), WidgetWriteOrder())
            assertSame(StoredRules.Unreadable, store.readRules())
            assertSame(StoredState.Unreadable, store.readState())
            val readable = File(folder, "state")
            val state = BirthdayReminderState("2026-11-15", emptyMap(), emptyList())
            FileBlob(readable).write(BirthdayRules.stateJson(state).toString())
            assertEquals(StoredState.Found(state), files.readState())
        } finally {
            folder.deleteRecursively()
        }
    }
}
