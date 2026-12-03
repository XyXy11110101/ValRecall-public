package app.valrecall.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WidgetNavigationTest {
    @Test fun coldLaunchConsumesOnceAndInputHandshakeCannotBeReused() {
        val navigation = WidgetNavigation()
        navigation.receive(WidgetTarget("add-task").json().toString())
        val target = navigation.consume()!!
        assertEquals("add-task", target.getString("kind"))
        assertNull(navigation.consume())
        assertFalse(navigation.inputReady("wrong-id"))
        assertTrue(navigation.inputReady(target.getString("id")))
        assertFalse(navigation.inputReady(target.getString("id")))
    }

    @Test fun aNewTapSupersedesOlderNavigationWithoutRepeatingItsKeyboard() {
        val navigation = WidgetNavigation()
        navigation.receive(WidgetTarget("add-task").json().toString())
        val previous = navigation.consume()!!.getString("id")
        navigation.receive(WidgetTarget("task", "epoch", "task", "2026-10-26").json().toString())
        assertFalse(navigation.inputReady(previous))
        val current = navigation.consume()!!
        assertEquals("task", current.getString("kind"))
        assertFalse(navigation.inputReady(current.getString("id")))
    }

    @Test fun pendingNavigationSurvivesRecreationButConsumedNavigationDoesNot() {
        val first = WidgetNavigation()
        first.receive(WidgetTarget("tasks").json().toString())
        val restored = WidgetNavigation()
        restored.restore(first.save()!!)
        assertEquals("tasks", restored.consume()!!.getString("kind"))
        assertNull(restored.save())
    }

    @Test fun repeatedClicksCreateFreshOneShotDestinations() {
        val navigation = WidgetNavigation()
        val raw = WidgetTarget("add-task").json().toString()
        navigation.receive(raw)
        val first = navigation.consume()!!.getString("id")
        navigation.receive(raw)
        val second = navigation.consume()!!.getString("id")
        assertNotEquals(first, second)
        assertFalse(navigation.inputReady(first))
        assertTrue(navigation.inputReady(second))
    }

    @Test fun opaqueTaskIdentitySurvivesNavigationWithoutBecomingAPathOrCommand() {
        val opaqueId = "任务:本周/复习:" + "中".repeat(503)
        assertEquals(512, opaqueId.length)
        val navigation = WidgetNavigation()
        navigation.receive(WidgetTarget("task", "epoch", opaqueId, "2026-10-26").json().toString())
        assertEquals(opaqueId, navigation.consume()!!.getString("taskId"))
        val escapedId = "任务:" + "\u0000".repeat(509)
        navigation.receive(WidgetTarget("task", "epoch", escapedId, "2026-10-26").json().toString())
        assertEquals(escapedId, navigation.consume()!!.getString("taskId"))
        assertThrows(Exception::class.java) {
            WidgetNavigation.parseTarget(WidgetTarget("task", "epoch", opaqueId + "中", "2026-10-26").json().toString())
        }
        assertThrows(Exception::class.java) {
            WidgetNavigation.parseTarget(WidgetTarget("task", "epoch", "   ", "2026-10-26").json().toString())
        }
    }

    @Test fun rejectsArbitraryCommandsIncompleteTargetsAndExtraFields() {
        val invalid = listOf(
            WidgetTarget("complete-task").json(),
            WidgetTarget("task").json(),
            WidgetTarget("add-task", "epoch").json(),
            WidgetTarget("task", "epoch", "task", "2026-02-30").json(),
            WidgetTarget("tasks").json().put("url", "https://example.org"),
            WidgetTarget("tasks").json().put("version", "1"),
        )
        invalid.forEach { value ->
            assertThrows(Exception::class.java) { WidgetNavigation.parseTarget(value.toString()) }
        }
    }

    @Test fun aBirthdayTargetIsVersionTwoWithTheKeysThePageReads() {
        val navigation = WidgetNavigation()
        navigation.receive(BirthdayTarget("birthday-one").json().toString())
        val target = navigation.consume()!!
        assertEquals(setOf("version", "id", "kind", "birthdayId"), target.keys().asSequence().toSet())
        assertEquals(2, target.get("version"))
        assertEquals("birthday", target.getString("kind"))
        assertEquals("birthday-one", target.getString("birthdayId"))
        assertTrue(NativePolicy.validIdentifier(target.getString("id")))
        assertNull(navigation.consume())
        // Only the add-task destination opens the keyboard.
        assertFalse(navigation.inputReady(target.getString("id")))
        navigation.receive(BirthdayTarget(null).json().toString())
        val list = navigation.consume()!!
        assertSame(JSONObject.NULL, list.get("birthdayId"))
        assertNotEquals(target.getString("id"), list.getString("id"))
    }

    @Test fun aPendingBirthdayTargetSurvivesRecreation() {
        val first = WidgetNavigation()
        first.receive(BirthdayTarget("birthday-one").json().toString())
        val saved = first.save()!!
        val restored = WidgetNavigation()
        restored.restore(saved)
        assertEquals("birthday-one", restored.consume()!!.getString("birthdayId"))
        assertNull(restored.save())
        listOf(
            JSONObject(saved).put("epoch", JSONObject.NULL),
            JSONObject(saved).apply { remove("id") },
            JSONObject(saved).put("id", "bad id"),
            JSONObject(saved).put("birthdayId", "bad id"),
            JSONObject(saved).put("version", 1),
        ).forEach { invalid ->
            assertThrows(invalid.toString(), Exception::class.java) { WidgetNavigation().restore(invalid.toString()) }
        }
        // A version 1 destination is restored as before.
        val task = WidgetNavigation()
        task.receive(WidgetTarget("task", "epoch", "task", "2026-10-26").json().toString())
        val again = WidgetNavigation()
        again.restore(task.save()!!)
        assertEquals("task", again.consume()!!.getString("kind"))
    }

    @Test fun rejectsMalformedBirthdayTargets() {
        assertEquals(BirthdayTarget("x".repeat(100)), WidgetNavigation.parseTarget(BirthdayTarget("x".repeat(100)).json().toString()))
        assertEquals(BirthdayTarget(null), WidgetNavigation.parseTarget(BirthdayTarget(null).json().toString()))
        val invalid = listOf(
            BirthdayTarget("bad id").json(),
            BirthdayTarget("x".repeat(101)).json(),
            BirthdayTarget("").json(),
            BirthdayTarget("birthday-one").json().put("birthdayId", 5),
            BirthdayTarget("birthday-one").json().put("kind", "tasks"),
            BirthdayTarget("birthday-one").json().put("version", 1),
            BirthdayTarget("birthday-one").json().put("version", 3),
            BirthdayTarget("birthday-one").json().put("version", "2"),
            BirthdayTarget("birthday-one").json().put("epoch", JSONObject.NULL),
            BirthdayTarget("birthday-one").json().put("url", "https://example.org"),
            BirthdayTarget("birthday-one").json().apply { remove("birthdayId") },
            WidgetTarget("tasks").json().put("version", 2),
        )
        invalid.forEach { value ->
            assertThrows(value.toString(), Exception::class.java) { WidgetNavigation.parseTarget(value.toString()) }
        }
    }

    @Test fun versionOneTargetsParseAsBefore() {
        val task = WidgetTarget("task", "epoch", "task", "2026-10-26")
        assertEquals(task, WidgetNavigation.parseTarget(task.json().toString()))
        assertEquals(WidgetTarget("add-task"), WidgetNavigation.parseTarget(WidgetTarget("add-task").json().toString()))
        assertEquals(1, WidgetTarget("tasks").json().get("version"))
    }

    @Test fun bridgeOnlyExposesConsumeAndOneShotInputAcknowledgement() {
        val request = JSONObject().put("id", "request").put("type", "navigation.consume").put("payload", JSONObject())
        assertEquals("navigation.consume", NativePolicy.parseRequest(request.toString()).type)
        request.getJSONObject("payload").put("target", "wallet")
        assertThrows(Exception::class.java) { NativePolicy.parseRequest(request.toString()) }
        request.put("type", "navigation.inputReady").put("payload", JSONObject().put("id", "one-shot"))
        assertEquals("navigation.inputReady", NativePolicy.parseRequest(request.toString()).type)
        request.getJSONObject("payload").put("command", "anything")
        assertThrows(Exception::class.java) { NativePolicy.parseRequest(request.toString()) }
    }
}
