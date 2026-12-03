package app.valrecall.mobile

import org.json.JSONObject
import java.util.UUID

/** What a tap may open: a version 1 task destination or a version 2 birthday. */
sealed interface NavigationTarget {
    val kind: String
    fun json(): JSONObject
}

data class WidgetTarget(override val kind: String, val epoch: String? = null, val taskId: String? = null, val occurrenceDate: String? = null) : NavigationTarget {
    override fun json(): JSONObject = JSONObject().put("version", 1).put("kind", kind)
        .put("epoch", epoch ?: JSONObject.NULL).put("taskId", taskId ?: JSONObject.NULL)
        .put("occurrenceDate", occurrenceDate ?: JSONObject.NULL)
}

/** A tapped birthday notification: that birthday, or the list when the id is null. */
data class BirthdayTarget(val birthdayId: String?) : NavigationTarget {
    override val kind: String get() = "birthday"
    override fun json(): JSONObject = JSONObject().put("version", 2).put("kind", kind)
        .put("birthdayId", birthdayId ?: JSONObject.NULL)
}

/** One pending navigation, no task writes and no arbitrary WebView destinations. */
class WidgetNavigation {
    private var pending: JSONObject? = null
    private var inputId: String? = null

    fun receive(raw: String) {
        val target = parseTarget(raw)
        pending = target.json().put("id", UUID.randomUUID().toString())
        inputId = null
    }

    fun consume(): JSONObject? {
        val next = pending
        pending = null
        if (next != null) inputId = if (next.getString("kind") == "add-task") next.getString("id") else null
        return next
    }

    fun inputReady(id: String): Boolean {
        if (id != inputId) return false
        inputId = null
        return true
    }

    fun save(): String? = pending?.toString()

    fun restore(raw: String) {
        val value = JSONObject(raw)
        val version = WidgetPolicy.integer(value, "version", 2)
        WidgetPolicy.keys(value, if (version == 2L) BIRTHDAY_KEYS + "id" else TASK_KEYS + "id")
        require(NativePolicy.validIdentifier(WidgetPolicy.text(value, "id")))
        val copy = JSONObject(value.toString()).apply { remove("id") }
        parseTarget(copy.toString())
        pending = value
        inputId = null
    }

    companion object {
        const val ACTION = "app.valrecall.mobile.OPEN_WIDGET"
        const val EXTRA = "app.valrecall.mobile.WIDGET_TARGET"
        private val TASK_KEYS = setOf("version", "kind", "epoch", "taskId", "occurrenceDate")
        private val BIRTHDAY_KEYS = setOf("version", "kind", "birthdayId")

        fun parseTarget(raw: String): NavigationTarget {
            // A valid 512-unit identity can require six JSON bytes per escaped code unit.
            require(raw.toByteArray(Charsets.UTF_8).size <= 4096)
            val value = JSONObject(raw)
            return when (WidgetPolicy.integer(value, "version", 2)) {
                1L -> taskTarget(value)
                2L -> birthdayTarget(value)
                else -> throw IllegalArgumentException("导航版本无效。")
            }
        }

        private fun taskTarget(value: JSONObject): WidgetTarget {
            WidgetPolicy.keys(value, TASK_KEYS)
            val kind = WidgetPolicy.text(value, "kind")
            require(kind in setOf("tasks", "task", "add-task"))
            fun optional(name: String): String? = if (value.get(name) === JSONObject.NULL) null else WidgetPolicy.text(value, name)
            val epoch = optional("epoch")
            val taskId = optional("taskId")
            val date = optional("occurrenceDate")
            if (kind == "task") {
                require(epoch != null && NativePolicy.validIdentifier(epoch))
                require(taskId != null && WidgetPolicy.validTaskId(taskId))
                require(date != null)
                WidgetPolicy.date(date)
            } else require(epoch == null && taskId == null && date == null)
            return WidgetTarget(kind, epoch, taskId, date)
        }

        /** The same shape readWidgetNavigation accepts on the web: a sync id or null. */
        private fun birthdayTarget(value: JSONObject): BirthdayTarget {
            WidgetPolicy.keys(value, BIRTHDAY_KEYS)
            require(WidgetPolicy.text(value, "kind") == "birthday")
            val id = if (value.get("birthdayId") === JSONObject.NULL) null else WidgetPolicy.text(value, "birthdayId")
            require(id == null || BirthdayRules.isSyncId(id))
            return BirthdayTarget(id)
        }
    }
}
