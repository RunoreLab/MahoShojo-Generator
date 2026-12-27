package me.colanns.mahoshojo.mobile

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LocalStoreTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val name = "rpg-test-" + UUID.randomUUID() + ".db"
    private val document = """{"version":1,"saves":[{"name":"鸢🌙"}],"blueprints":[]}"""

    @After fun cleanDatabase() {
        context.deleteDatabase(name)
    }

    private fun request() = JSONObject().put("version", 1)
    private fun LocalStore.read() = call("rpgRead", request())
    private fun LocalStore.write(revision: Number, value: String) = call(
        "rpgWrite", request().put("expectedRevision", revision).put("document", value)
    )

    private fun failure(code: String, action: () -> Unit) {
        assertEquals(code, assertThrows(LocalStoreError::class.java) { action() }.code)
    }

    @Test fun preservesExactTextAcrossReopenAndOnlyOneWriterCanAdvance() {
        LocalStore(context, name).use { store ->
            val initial = store.read()
            assertEquals(1, initial.getInt("version"))
            assertEquals(0L, initial.getLong("revision"))
            assertTrue(initial.has("document") && initial.isNull("document"))
            assertEquals(1L, store.write(0, document).getLong("revision"))
        }
        LocalStore(context, name).use { store ->
            assertEquals(document, store.read().getString("document"))
            failure("rpg-conflict") { store.write(0, "{}") }
            val executor = Executors.newFixedThreadPool(2)
            val start = CountDownLatch(1)
            try {
                val outcomes = listOf("左", "右").map { side ->
                    executor.submit<String> {
                        start.await()
                        try {
                            store.write(1, JSONObject().put("side", side).toString()).getString("revision")
                        } catch (e: LocalStoreError) {
                            e.code
                        }
                    }
                }
                start.countDown()
                assertEquals(setOf("2", "rpg-conflict"), outcomes.map { it.get(30, TimeUnit.SECONDS) }.toSet())
                assertEquals(2L, store.read().getLong("revision"))
            } finally {
                executor.shutdownNow()
            }
        }
    }

    @Test fun rejectsMalformedEnvelopesAndHonorsFourMiBUtf8EvenBeyondCursorWindow() {
        LocalStore(context, name).use { store ->
            failure("rpg-invalid") { store.call("rpgRead", request().put("path", "untrusted")) }
            failure("rpg-invalid") { store.call("rpgRead", JSONObject().put("version", "1")) }
            failure("rpg-invalid") { store.call("rpgDelete", request()) }
            for (revision in listOf(-1L, 1.5, 9007199254740991L)) {
                failure("rpg-invalid") { store.write(revision, "{}") }
            }
            for (bad in listOf(
                "null", "[]", "1", "{", "{'x':2}", "{}{}", """{"x":}""",
                """{"x":truE}""", """{"x":1.}""", """{"x":"\q"}""", "{\"x\":\"\n\"}"
            )) {
                failure("rpg-invalid") { store.write(0, bad) }
            }
            val valid = """{"card":"鸢🌙\n\"\\", "stage":1.0E+02}"""
            val full = valid + " ".repeat(4 * 1024 * 1024 - valid.toByteArray().size)
            failure("rpg-invalid") { store.write(0, full + " ") }
            store.write(0, full)
            assertEquals(full, store.read().getString("document"))
        }
    }

    @Test fun databaseFullDoesNotOverwriteOrAdvanceThePreviousSave() {
        val previous = """{"stage":3,"character":"小锦"}"""
        val helper = RpgDatabase(context, name)
        LocalStore(helper).use { store ->
            store.write(0, previous)
            // 只限制本次临时数据库可分配的页数，不消耗设备剩余空间。
            val db = helper.writableDatabase
            val limit = db.setMaximumSize(db.pageSize * 16)
            assertTrue(limit in 1L..(512L * 1024))
            val larger = JSONObject().put("text", "a".repeat(768 * 1024)).toString()
            failure("rpg-unavailable") { store.write(1, larger) }
        }
        LocalStore(context, name).use { reopened ->
            val snapshot = reopened.read()
            assertEquals(1L, snapshot.getLong("revision"))
            assertEquals(previous, snapshot.getString("document"))
            assertEquals(2L, reopened.write(1, """{"stage":4}""").getLong("revision"))
        }
    }

    private fun legacy(value: String) {
        context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { db ->
            db.execSQL("CREATE TABLE rpg_storage(singleton INTEGER PRIMARY KEY, document TEXT)")
            db.execSQL("INSERT INTO rpg_storage VALUES(1, ?)", arrayOf(value))
            db.version = 1
        }
    }

    @Test fun upgradesLegacyDocumentAndRefusesMissingSingleton() {
        legacy(document)
        LocalStore(context, name).use { store ->
            assertEquals(1L, store.read().getLong("revision"))
            assertEquals(document, store.read().getString("document"))
            assertEquals(2L, store.write(1, "{}").getLong("revision"))
        }
        context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { db ->
            assertEquals(2, db.version)
            db.execSQL("DELETE FROM rpg_storage")
        }
        LocalStore(context, name).use { store ->
            failure("rpg-unavailable") { store.read() }
            failure("rpg-unavailable") { store.write(0, document) }
        }
    }

    @Test fun invalidMigrationRollsBackWithoutLosingRecoveryData() {
        legacy("[]")
        LocalStore(context, name).use { store ->
            failure("rpg-unavailable") { store.read() }
        }
        context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { db ->
            assertEquals(1, db.version)
            db.compileStatement("SELECT document FROM rpg_storage").use {
                assertEquals("[]", it.simpleQueryForString())
            }
        }
    }

    @Test fun mismatchedVersionCannotResetRevisions() {
        LocalStore(context, name).use { store ->
            store.write(0, "{}")
            store.write(1, document)
        }
        context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { it.version = 1 }
        LocalStore(context, name).use { store ->
            failure("rpg-unavailable") { store.read() }
        }
        context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null).use { db ->
            db.compileStatement("SELECT revision FROM rpg_storage").use {
                assertEquals(2L, it.simpleQueryForLong())
            }
        }
    }

    private fun ciphertext(ref: String): File {
        val digest = MessageDigest.getInstance("SHA-256").digest(ref.toByteArray())
        val fileName = digest.joinToString("") { "%02x".format(it) }
        return File(context.noBackupFilesDir, "mobile-vault-v1/$fileName")
    }

    @Test fun credentialsStayEncryptedAreBoundToTheReferenceAndCanBeRemoved() {
        val vault = Vault(context)
        val first = "provider:" + UUID.randomUUID() + ":api-key"
        val second = "provider:" + UUID.randomUUID() + ":api-key"
        val value = "synthetic-test-value-" + UUID.randomUUID()
        try {
            assertNull(vault.read(first))
            assertThrows(VaultError::class.java) { vault.set("../untrusted", value) }
            assertThrows(VaultError::class.java) { vault.set(first, "鸢".repeat(3000)) }
            vault.set(first, value)
            assertTrue(vault.has(first))
            assertEquals(value, Vault(context).read(first))
            val bytes = ciphertext(first).readBytes()
            assertFalse(bytes.toString(Charsets.UTF_8).contains(value))
            vault.set(second, value)
            assertFalse(bytes.contentEquals(ciphertext(second).readBytes()))
            ciphertext(second).writeBytes(bytes)
            assertThrows(VaultError::class.java) { vault.read(second) }
            assertThrows(VaultError::class.java) { vault.has(second) }
            vault.delete(first)
            vault.delete(first)
            assertFalse(vault.has(first))
        } finally {
            vault.delete(first)
            vault.delete(second)
        }
    }
}
