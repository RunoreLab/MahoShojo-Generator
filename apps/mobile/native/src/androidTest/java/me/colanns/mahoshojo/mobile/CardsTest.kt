package me.colanns.mahoshojo.mobile

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CardsTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val name = "cards-" + UUID.randomUUID() + ".db"
    private val cards = Cards(context, name)
    private val data = """{"n":922337203685477580812345,"nested":[{"updatedAt":"old","title":"\",{},[]"}],"glyph":"\ud800"}"""

    @After fun cleanup() {
        cards.close()
        context.deleteDatabase(name)
    }

    private fun record(
        id: String, type: String = "character", text: String = data,
        updated: String = "2039-05-02T12:00:00.010Z"
    ) = """{"id":"$id","schemaVersion":1,"storageLocation":"local","cardType":"$type",
        "title":"鸢🌙","data":$text,"contentDigest":"sha256:0123456789abcdef",
        "provenance":{"kind":"unsigned","execution":"imported"},
        "updatedAt":"$updated","createdAt":"2022-10-31T00:00:00Z"}"""

    private fun write(value: String, op: String = "cardInsert") =
        cards.call(op, JSONObject().put("record", value)).getBoolean("written")

    private fun byId(op: String, id: String) = cards.call(op, JSONObject().put("id", id))
    private fun get(id: String) = byId("cardGet", id).getString("record")
    private fun list(limit: Int = 10) = JSONObject().put("limit", limit)
    private fun page(query: JSONObject) = cards.call("cardList", query)
    private fun ids(query: JSONObject): List<String> {
        val items = page(query).getJSONArray("items")
        return (0 until items.length()).map { JSONObject(items.getString(it)).getString("id") }
    }

    @Test fun insertDeleteRestorePurgeKeepPayloadAndDigestVerbatim() {
        val id = "local:鸢"
        val value = record(id)
        assertTrue(write(value))
        assertFalse(write(record(id, text = "null")))
        assertEquals(value, get(id))
        byId("cardPurge", id)
        assertEquals(value, get(id))
        assertThrows(CardsError::class.java) {
            write(record(id, updated = "2024-01-01T00:00:00Z"), "cardPut")
        }
        byId("cardDelete", id)
        val deleted = get(id)
        val meta = JSONObject(deleted)
        assertEquals(meta.getString("updatedAt"), meta.getString("deletedAt"))
        assertTrue(Instant.parse(meta.getString("updatedAt")) >= Instant.parse("2039-05-02T12:00:00.010Z"))
        assertTrue(deleted.contains(data))
        assertEquals(emptyList<String>(), ids(list()))
        assertEquals(listOf(id), ids(list().put("includeDeleted", true)))
        byId("cardDelete", id)
        assertEquals(deleted, get(id))
        assertFalse(write(value))
        assertThrows(CardsError::class.java) { write(value, "cardPut") }
        byId("cardRestore", id)
        val restored = get(id)
        assertFalse(JSONObject(restored).has("deletedAt"))
        assertTrue(restored.contains(data))
        assertEquals("sha256:0123456789abcdef", JSONObject(restored).getString("contentDigest"))
        byId("cardRestore", id)
        assertEquals(restored, get(id))
        byId("cardDelete", id)
        byId("cardPurge", id)
        byId("cardPurge", id)
        assertTrue(byId("cardGet", id).isNull("record"))
    }

    @Test fun cursorUsesMillisecondsAndIdWithStableFilters() {
        write(record("c", "history"))
        write(record("b:2", "scenario", updated = "2039-05-02T20:00:00.010999+0800"))
        write(record("d", "questionnaire", updated = "2039-05-02T12:00:00.009Z"))
        write(record("a", updated = "2039-05-02T12:00:00.010Z"))
        val first = page(list(2))
        assertEquals(listOf("a", "b:2"), ids(list(2)))
        val after = list(2).put("cursor", first.getString("nextCursor"))
        assertEquals(listOf("c", "d"), ids(after))
        assertFalse(page(after).has("nextCursor"))
        assertEquals(listOf("b:2", "d"), ids(list().put("cardTypes", JSONArray().put("scenario").put("questionnaire"))))
        assertEquals(4, ids(list().put("cardTypes", JSONArray())).size)
    }

    @Test fun rejectsUnsupportedAuthorityInvalidInputAndOverBudgetPagesAreSplit() {
        for (value in listOf(
            record("a").replace("unsigned", "official-signed"),
            record("a").replace("local", "cloud"),
            record("a", type = "unknown"),
            record("a", text = JSONObject.quote("鸢".repeat(350000))),
            record("a").dropLast(1) + ""","id":"other"}"""
        )) {
            assertThrows(CardsError::class.java) { write(value) }
        }
        for (query in listOf(
            list(0), list(101), list().put("cursor", "x"), list().put("includeDeleted", "true"),
            list().put("cardTypes", JSONArray().put("character").put("character")), list().put("sql", "ignored")
        )) {
            assertThrows(CardsError::class.java) { page(query) }
        }
        // 中文字符跨 UTF-8 字节边界，不能按 UTF-16 长度误判可合成一页。
        val large = JSONObject.quote("星".repeat(255000))
        for (id in listOf("a", "b", "c")) write(record(id, text = large))
        val first = page(list())
        assertTrue(first.toString().toByteArray().size <= 2 * 1024 * 1024)
        assertEquals(2, first.getJSONArray("items").length())
        assertEquals(listOf("c"), ids(list().put("cursor", first.getString("nextCursor"))))
    }

    @Test fun concurrentFirstInsertKeepsExactlyOneOriginal() {
        val executor = Executors.newFixedThreadPool(2)
        val start = CountDownLatch(1)
        val values = listOf(record("race", text = "1"), record("race", text = "2"))
        try {
            val tasks = values.map { value -> executor.submit<Boolean> { start.await(); write(value) } }
            start.countDown()
            val result = tasks.map { it.get(30, TimeUnit.SECONDS) }
            assertEquals(1, result.count { it })
            assertEquals(values[result.indexOf(true)], get("race"))
        } finally {
            executor.shutdownNow()
        }
    }
}
