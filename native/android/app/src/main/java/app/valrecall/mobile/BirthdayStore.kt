package app.valrecall.mobile

import android.content.Context
import android.util.AtomicFile
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

/**
 * The accepted reminder rules (birthdays-v1.json) and the reminder state (birthday-state-v1.json),
 * in the no-backup folder like the widget cache. The activity, the receiver and the widget all make
 * their own instance, so the lock and the publish order are shared by the process.
 */
class BirthdayStore(context: Context) : BirthdayFiles {
    private val folder = context.noBackupFilesDir
    private val files = BirthdayFileStore(
        AtomicBlob(AtomicFile(File(folder, "birthdays-v1.json"))),
        AtomicBlob(AtomicFile(File(folder, "birthday-state-v1.json"))),
        order,
    )
    private val asked = File(folder, "notification-asked-v1")

    fun begin(session: String) = synchronized(lock) { files.begin(session) }
    fun end(session: String) = synchronized(lock) { files.end(session) }
    fun publish(session: String, payload: JSONObject): BirthdayPublishResult = synchronized(lock) { files.publish(session, payload) }
    override fun readRules(): StoredRules = synchronized(lock) { files.readRules() }
    override fun readState(): StoredState = synchronized(lock) { files.readState() }
    override fun writeState(state: BirthdayReminderState) = synchronized(lock) { files.writeState(state) }

    /** Whether the notification permission dialog was shown before. */
    fun notificationsAsked(): Boolean = synchronized(lock) { asked.exists() }

    fun rememberNotificationsAsked() {
        synchronized(lock) { if (!asked.exists()) asked.createNewFile() }
    }

    private class AtomicBlob(private val file: AtomicFile) : BirthdayBlob {
        override fun read(): String? {
            // openRead restores a backup copy first, so the base file is the one to look for.
            val bytes = readUnlessMissing({ file.baseFile.exists() }) {
                file.openRead().use { stream ->
                    val buffer = ByteArray(8192)
                    val output = ByteArrayOutputStream()
                    while (output.size() <= MAX_BYTES) {
                        val count = stream.read(buffer, 0, minOf(buffer.size, MAX_BYTES + 1 - output.size()))
                        if (count < 0) break
                        output.write(buffer, 0, count)
                    }
                    output.toByteArray()
                }
            } ?: return null
            check(bytes.size <= MAX_BYTES) { "生日提醒文件过大。" }
            return Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes)).toString()
        }

        override fun write(text: String) {
            val stream = file.startWrite()
            try {
                stream.write(text.toByteArray(Charsets.UTF_8))
                file.finishWrite(stream)
            } catch (error: Exception) {
                file.failWrite(stream)
                throw error
            }
        }
    }

    companion object {
        /** Well above 1000 rows of rules; a larger file is unreadable, not cut short. */
        private const val MAX_BYTES = 1024 * 1024
        private val lock = Any()
        private val order = WidgetWriteOrder()
    }
}
