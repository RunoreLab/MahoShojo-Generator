package me.colanns.mahoshojo.mobile

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.contract.ActivityResultContract
import androidx.core.app.ActivityOptionsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.UUID
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ExportDraftTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val directory = File(context.noBackupFilesDir, "export-test-" + UUID.randomUUID())
    private val drafts = ExportDraft(directory)
    private val data = ExportData("历练🌙.json", "application/json", """{"内容":"夜灯"}""".toByteArray())
    private val chosen = Uri.parse("content://test.documents/document/42")
    private val cancelled = ActivityResult(Activity.RESULT_CANCELED, null)

    @After fun clean() {
        directory.listFiles()?.forEach { it.delete() }
        directory.delete()
    }

    private fun result(uri: Uri) = ActivityResult(Activity.RESULT_OK, Intent().setData(uri))

    @Test fun reopenAndChooseANewDestinationOnlyAfterAnExplicitRetry() {
        val first = drafts.stage(data)
        val reboot = ExportDraft(directory)
        val pending = reboot.inspect()!!
        assertEquals(5, pending.length())
        assertEquals(first.id, pending.getString("id"))
        assertEquals(data.name, pending.getString("name"))
        assertEquals(data.mime, pending.getString("mime"))
        assertEquals(data.bytes.size, pending.getInt("byteLength"))
        assertFalse(pending.getBoolean("unreadable"))
        assertThrows(ExportError::class.java) { reboot.stage(data) }
        assertFalse(reboot.completeSelection(first.id, true, cancelled, context.packageName) { _, _ -> fail() })
        assertEquals(first, reboot.ticket(first.id))
        assertThrows(IOException::class.java) {
            reboot.completeSelection(first.id, true, result(chosen), context.packageName) { _, _ ->
                throw IOException("测试写入中断")
            }
        }
        val restored = ExportDraft(directory)
        val reselected = Uri.parse("content://test.documents/document/43")
        assertTrue(restored.completeSelection(first.id, true, result(reselected), context.packageName) { uri, bytes ->
            assertEquals(reselected, uri)
            assertArrayEquals(data.bytes, bytes)
        })
        assertNull(restored.inspect())
        assertTrue(directory.listFiles()!!.isEmpty())
    }

    @Test fun staleResultsAndCancellationsNeverOpenTheDestinationOrRemoveANewerDraft() {
        val first = drafts.stage(data)
        assertFalse(drafts.completeSelection(first.id, false, cancelled, context.packageName) { _, _ -> fail() })
        assertNull(drafts.inspect())
        val second = drafts.stage(ExportData("新作品.txt", "text/plain", "新内容".toByteArray()))
        assertNotEquals(first.id, second.id)
        for (late in listOf(result(chosen), cancelled)) {
            assertThrows(ExportError::class.java) {
                drafts.completeSelection(first.id, false, late, context.packageName) { _, _ -> fail() }
            }
        }
        assertThrows(ExportError::class.java) { drafts.discard(first.id) }
        assertEquals(second, drafts.ticket(second.id))
        drafts.discard(second.id)
        assertNull(drafts.inspect())
    }

    @Test fun invalidSelectionAndCorruptDataFailBeforeOpeningAnExternalFile() {
        val ticket = drafts.stage(data)
        for (response in listOf(
            ActivityResult(Activity.RESULT_OK, null),
            ActivityResult(Activity.RESULT_CANCELED, Intent().setData(chosen)),
            result(Uri.parse("file:///invalid")),
            result(Uri.parse("content://0@" + context.packageName + ".fileprovider/exports/file"))
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                drafts.completeSelection(ticket.id, false, response, context.packageName) { _, _ -> fail() }
            }
        }
        assertEquals(ticket, drafts.ticket(ticket.id))
        RandomAccessFile(directory.listFiles()!!.single(), "rw").use { stream ->
            val offset = stream.length() - 1
            stream.seek(offset)
            val previous = stream.readUnsignedByte()
            stream.seek(offset)
            stream.writeByte(previous xor 1)
        }
        val corrupt = ExportDraft(directory)
        assertTrue(corrupt.inspect()!!.getBoolean("unreadable"))
        assertThrows(IllegalStateException::class.java) {
            corrupt.completeSelection(ticket.id, true, result(chosen), context.packageName) { _, _ -> fail() }
        }
        corrupt.discard(ticket.id)
        assertNull(corrupt.inspect())
    }

    private class Owner : LifecycleOwner {
        override val lifecycle = LifecycleRegistry(this).apply { currentState = Lifecycle.State.RESUMED }
    }

    private class Registry : ActivityResultRegistry() {
        var code = -1
        override fun <I, O> onLaunch(
            requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?,
        ) {
            code = requestCode
        }
    }

    @Test fun aRestoredRegistryCannotDeliverTheOldPickerResultToARetry() {
        instrumentation.runOnMainSync {
            val owner = Owner()
            val original = Registry()
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            ExportPicker(original, owner.lifecycle).choose(intent) { fail("旧选择器已失效") }
            val state = Bundle().also { original.onSaveInstanceState(it) }
            owner.lifecycle.currentState = Lifecycle.State.DESTROYED

            val next = Registry().apply { onRestoreInstanceState(state) }
            val nextOwner = Owner()
            val received = mutableListOf<Uri?>()
            val picker = ExportPicker(next, nextOwner.lifecycle)
            picker.choose(intent) { received.add(it.data?.data) }
            assertNotEquals(original.code, next.code)
            val old = Intent().setData(Uri.parse("content://test.documents/document/stale"))
            next.dispatchResult(original.code, Activity.RESULT_OK, old)
            original.dispatchResult(original.code, Activity.RESULT_OK, old)
            assertTrue(received.isEmpty())
            next.dispatchResult(next.code, Activity.RESULT_OK, Intent().setData(chosen))
            next.dispatchResult(next.code, Activity.RESULT_OK, old)
            assertEquals(listOf(chosen), received)
            nextOwner.lifecycle.currentState = Lifecycle.State.DESTROYED
        }
    }
}
