package me.colanns.mahoshojo.mobile

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** 所有请求只发送到测试自身的回环监听器，使用独立临时库和虚构凭据。 */
@RunWith(AndroidJUnit4::class)
class DirectTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val dbName = "direct-" + UUID.randomUUID() + ".db"
    private lateinit var direct: Direct
    private lateinit var server: ServerSocket
    private val url get() = "http://127.0.0.1:" + server.localPort + "/custom/v1"
    private val canary = "test-marker-" + UUID.randomUUID()

    @Before fun setup() {
        direct = Direct(context, dbName)
        server = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
        server.soTimeout = 5000
    }

    @After fun teardown() {
        try {
            server.close()
            val id = direct.call("directCurrent", JSONObject()).opt("requestId")
            if (id is String) direct.call("directCancel", JSONObject().put("requestId", id))
            val profile = direct.call("directProfile", JSONObject()).optJSONObject("profile")
            if (profile != null) direct.call("directDelete", JSONObject().put("profileId", profile.getString("id")))
        } finally {
            direct.close()
            context.deleteDatabase(dbName)
        }
    }

    private fun settings(base: String = url, key: String = ""): JSONObject =
        JSONObject().put("name", "本机测试").put("baseUrl", base).put("model", "test-1")
            .put("apiKey", key).put("allowPublicHttp", false)

    private fun save(key: String = ""): String {
        val result = direct.call("directSave", settings(key = key)).getJSONObject("profile")
        assertEquals(key.isNotEmpty(), result.getBoolean("hasKey"))
        assertFalse(result.has("apiKey"))
        assertFalse(result.has("apiKeyRef"))
        assertFalse(result.toString().contains(canary))
        return result.getString("id")
    }

    private fun startPayload(profile: String, id: String = UUID.randomUUID().toString()) =
        JSONObject().put("requestId", id).put("profileId", profile).put("messages", JSONArray()
            .put(JSONObject().put("role", "user").put("content", "一只小猫")))

    private fun start(profile: String): String =
        direct.call("directStart", startPayload(profile)).getString("requestId")

    private fun poll(id: String, offset: Int = 0): JSONObject =
        direct.call("directPoll", JSONObject().put("requestId", id).put("offset", offset))

    private fun awaitResult(id: String, offset: Int = 0, done: (JSONObject) -> Boolean = {
        it.getString("status") != "running"
    }): JSONObject {
        repeat(500) {
            val result = poll(id, offset)
            if (done(result)) return result
            Thread.sleep(10)
        }
        throw AssertionError("未收到预期直连状态")
    }

    private fun expectRefused(block: () -> Unit) {
        try {
            block()
            fail("应拒绝不安全输入")
        } catch (e: DirectError) {
            assertFalse(e.message.orEmpty().contains(canary))
        }
    }

    private fun accept(key: Boolean = false): Socket {
        val socket = server.accept()
        socket.soTimeout = 5000
        try {
            val input = DataInputStream(socket.getInputStream())
            val header = StringBuilder()
            while (!header.endsWith("\r\n\r\n")) {
                assertTrue(header.length < 16384)
                header.append(input.readUnsignedByte().toChar())
            }
            val lines = header.toString().split("\r\n")
            assertEquals("POST /custom/v1/chat/completions HTTP/1.1", lines.first())
            val headers = lines.drop(1).filter { it.contains(':') }
                .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
            assertEquals(if (key) "Bearer $canary" else null, headers["authorization"])
            assertNull(headers["cookie"])
            assertEquals("text/event-stream", headers["accept"])
            val body = ByteArray(headers.getValue("content-length").toInt())
            input.readFully(body)
            val request = JSONObject(body.toString(Charsets.UTF_8))
            assertEquals(3, request.length())
            assertEquals("test-1", request.getString("model"))
            assertEquals("一只小猫", request.getJSONArray("messages").getJSONObject(0).getString("content"))
            assertTrue(request.getBoolean("stream"))
            return socket
        } catch (failure: Throwable) {
            socket.close()
            throw failure
        }
    }

    private fun Socket.sse(payload: String) {
        val headers = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nConnection: close\r\n\r\n"
        getOutputStream().apply { write((headers + payload).toByteArray()); flush() }
    }

    private fun delta(value: String) =
        "data: {\"choices\":[{\"delta\":{\"content\":" + JSONObject.quote(value) + "}}]}\r\n\r\n"

    private val done = "data: [DONE]\n\n"

    @Test fun policyAndShapeFailClosed() {
        for (invalid in listOf(
            "https://user:$canary@example.test", "https://example.test/?key=$canary",
            "https://example.test/v1#token", "ftp://example.test", "http://192.168.1.1/v1",
            "https://colanns.me", "https://api.mahoshojo.COLANNS.me./v1", "https://example.test/chat/completions",
            "http://localhost\\@example.test/", "http://127.0.0.999/v1", "http://example.test"
        )) expectRefused { direct.call("directSave", settings(invalid)) }
        expectRefused { direct.call("directSave", settings(key = "test\r\nCookie: injected")) }
        expectRefused { direct.call("directSave", settings().put("headers", JSONObject())) }
        assertTrue(direct.call("directProfile", JSONObject()).isNull("profile"))
        val allowed = direct.call("directSave", settings("http://192.168.1.1/v1").put("allowPublicHttp", true))
        assertTrue(allowed.getJSONObject("profile").getBoolean("allowPublicHttp"))
        val id = save()
        expectRefused { direct.call("directStart", startPayload(id).put("url", url)) }
        expectRefused { direct.call("directStart", startPayload(id).put("apiKey", canary)) }
        expectRefused { direct.call("directStart", startPayload(id).put("messages", JSONArray())) }
        expectRefused { direct.call("directStart", startPayload(id, "invalid")) }
        val oversized = startPayload(id)
        oversized.getJSONArray("messages").getJSONObject(0).put("content", "猫".repeat(350000))
        expectRefused { direct.call("directStart", oversized) }
        assertTrue(direct.call("directCurrent", JSONObject()).isNull("requestId"))
    }

    @Test fun mismatchedStoredTargetCannotInheritASecret() {
        val profile = save(canary)
        context.openOrCreateDatabase(dbName, Context.MODE_PRIVATE, null).use { db ->
            try {
                db.execSQL("UPDATE profile SET base_url=?", arrayOf(url + "/changed"))
                expectRefused { start(profile) }
                assertTrue(direct.call("directCurrent", JSONObject()).isNull("requestId"))
            } finally {
                db.execSQL("UPDATE profile SET base_url=?", arrayOf(url))
            }
        }
    }

    @Test fun missingOrDamagedCredentialStopsDispatchButDoesNotTrapTheProfile() {
        for (damaged in listOf(false, true)) {
            val id = save(canary)
            val ref = context.openOrCreateDatabase(dbName, Context.MODE_PRIVATE, null).use { db ->
                db.rawQuery("SELECT api_key_ref FROM profile", null).use {
                    assertTrue(it.moveToFirst())
                    it.getString(0)
                }
            }
            if (damaged) {
                val digest = java.security.MessageDigest.getInstance("SHA-256").digest(ref.toByteArray())
                val file = context.noBackupFilesDir.resolve("mobile-vault-v1")
                    .resolve(digest.joinToString("") { "%02x".format(it) })
                assertTrue(file.isFile)
                file.writeBytes(byteArrayOf(1, 2, 3))
            } else Vault(context).delete(ref)
            val view = direct.call("directProfile", JSONObject()).getJSONObject("profile")
            assertEquals(id, view.getString("id"))
            assertFalse(view.getBoolean("hasKey"))
            assertTrue(view.getBoolean("keyUnavailable"))
            assertFalse(view.toString().contains(canary) || view.toString().contains(ref))
            expectRefused { start(id) }
            assertTrue(direct.call("directCurrent", JSONObject()).isNull("requestId"))
            if (damaged) {
                direct.call("directDelete", JSONObject().put("profileId", id))
                assertTrue(direct.call("directProfile", JSONObject()).isNull("profile"))
            } else {
                assertNotEquals(id, save(canary))
                assertTrue(direct.call("directProfile", JSONObject()).getJSONObject("profile").getBoolean("hasKey"))
            }
        }
    }

    private fun pending() = direct.call("directPending", JSONObject()).getInt("count")
    private fun acknowledge(count: Int) = direct.call("directAcknowledge", JSONObject().put("count", count))

    @Test fun upgradePreservesClaimsAndCredentialWithoutFlaggingOldRequests() {
        val profile = save(canary)
        direct.close()
        val old = UUID.randomUUID().toString()
        // 在本测试独占的临时库重建 v1 表，其余配置和实际 Keystore 密文保持不变。
        context.openOrCreateDatabase(dbName, Context.MODE_PRIVATE, null).use { db ->
            db.execSQL("DROP TABLE dispatched")
            db.execSQL("CREATE TABLE dispatched(id TEXT PRIMARY KEY NOT NULL) WITHOUT ROWID")
            db.execSQL("INSERT INTO dispatched VALUES (?)", arrayOf(old))
            db.version = 1
        }
        direct = Direct(context, dbName)
        assertEquals(0, pending())
        expectRefused { direct.call("directStart", startPayload(profile, old)) }
        val active = start(profile)
        accept(true).use { it.sse(delta("旧连接可用") + done) }
        assertEquals("旧连接可用", awaitResult(active).getString("text"))
        direct.close()
        direct = Direct(context, dbName)
        assertEquals(0, pending())
    }

    @Test fun processLossWarnsWithoutReplayingAndAcknowledgementKeepsAllClaims() {
        val profile = save(canary)
        val first = start(profile)
        accept(true).use { socket ->
            socket.sse(delta("雨中的小猫"))
            awaitResult(first) { it.getString("text").isNotEmpty() }
            assertEquals(0, pending())
            direct.close()
        }
        direct = Direct(context, dbName)
        assertEquals(1, pending())
        assertTrue(direct.call("directCurrent", JSONObject()).isNull("requestId"))
        expectRefused { poll(first) }
        expectRefused { acknowledge(0) }
        expectRefused { acknowledge(2) }
        expectRefused { direct.call("directAcknowledge", JSONObject().put("count", "1")) }
        val second = start(profile)
        accept(true).use { socket ->
            socket.sse(delta("新的结果"))
            awaitResult(second) { it.getString("text").isNotEmpty() }
            assertEquals(1, pending())
            assertEquals(0, acknowledge(1).getInt("count"))
            assertEquals(0, pending())
            direct.close()
        }
        direct = Direct(context, dbName)
        assertEquals(1, pending())
        acknowledge(1)
        assertEquals(0, pending())
        expectRefused { direct.call("directStart", startPayload(profile, first)) }
        expectRefused { direct.call("directStart", startPayload(profile, second)) }
        server.soTimeout = 300
        try {
            server.accept().close()
            fail("不应重发旧请求")
        } catch (_: SocketTimeoutException) { }
    }

    @Test fun realSseKeepsKeyInNativeAndPreventsReplayAfterRestart() {
        val profile = save(canary)
        val first = start(profile)
        accept(true).use { it.sse(delta("猫🌸") + done) }
        val result = awaitResult(first)
        assertEquals("completed", result.getString("status"))
        assertEquals("猫🌸", result.getString("text"))
        assertEquals(first, direct.call("directCurrent", JSONObject()).getString("requestId"))
        assertEquals("🌸", poll(first, 1).getString("text"))
        expectRefused { poll(first, 2) }
        expectRefused { poll(first, 4) }
        direct.close()
        direct = Direct(context, dbName)
        assertTrue(direct.call("directProfile", JSONObject()).getJSONObject("profile").getBoolean("hasKey"))
        assertFalse(context.getDatabasePath(dbName).readBytes().toString(Charsets.ISO_8859_1).contains(canary))
        expectRefused { direct.call("directStart", startPayload(profile, first)) }
        val next = save()
        assertNotEquals(profile, next)
        expectRefused { start(profile) }
        val second = start(next)
        accept().use { it.sse(delta("另一次") + done) }
        assertEquals("completed", awaitResult(second).getString("status"))
    }

    @Test fun cancelDisconnectsAnActiveResponseAndKeepsPartialOutput() {
        val profile = save()
        val id = start(profile)
        accept().use { socket ->
            socket.sse(delta("保留部分"))
            awaitResult(id) { it.getString("text") == "保留部分" }
            expectRefused { save() }
            expectRefused { start(profile) }
            direct.call("directCancel", JSONObject().put("requestId", id))
            try {
                assertEquals(-1, socket.getInputStream().read())
            } catch (_: SocketException) {
                // TCP reset 同样代表上游确实观测到了取消。
            }
        }
        assertEquals("cancelled", poll(id).getString("status"))
        assertEquals("保留部分", poll(id).getString("text"))
    }

    @Test fun noAutomaticFollowupOrUpstreamErrorLeak() {
        val profile = save(canary)
        for (code in listOf(307, 408, 503)) {
            val id = start(profile)
            accept(true).use {
                val reply = "HTTP/1.1 $code Error\r\nLocation: $url\r\nRetry-After: 0\r\n" +
                    "Connection: close\r\nContent-Length: " + canary.length + "\r\n\r\n$canary"
                it.getOutputStream().write(reply.toByteArray())
            }
            val result = awaitResult(id)
            assertEquals("failed", result.getString("status"))
            assertFalse(result.toString().contains(canary))
        }
        server.soTimeout = 300
        try {
            server.accept().use { fail("出现未获授权的第二次派发") }
        } catch (_: SocketTimeoutException) { }
    }

    @Test fun deliveryBatchesPreserveSurrogatePairsAndFailureKeepsPriorText() {
        val profile = save()
        val first = start(profile)
        val prefix = "a".repeat(16383)
        accept().use { it.sse(delta(prefix + "🌸猫") + done) }
        val batch = awaitResult(first) { it.getString("text").isNotEmpty() }
        assertEquals(prefix, batch.getString("text"))
        assertEquals("running", batch.getString("status"))
        val tail = awaitResult(first, prefix.length)
        assertEquals("🌸猫", tail.getString("text"))
        assertEquals("completed", tail.getString("status"))
        for (suffix in listOf("", "data: {\"error\":{\"message\":\"$canary\"}}\n\n", "data: {\n\n")) {
            val id = start(profile)
            accept().use { it.sse(delta("部分正文") + suffix) }
            val failed = awaitResult(id)
            assertEquals("failed", failed.getString("status"))
            assertEquals("部分正文", failed.getString("text"))
            assertFalse(failed.toString().contains(canary))
        }
    }

    @Test fun splitUtf8CrLfAndCommentsAreParsedWithBounds() {
        val source = ("\uFEFF: heartbeat\r\n\r\ndata: {\"choices\":\r\ndata: " +
            "[{\"delta\":{\"content\":\"初🌟\"}}]}\r\n\r\n" + delta("末") + "data: [DONE]").toByteArray()
        val bytes = object : ByteArrayInputStream(source) {
            override fun read(buffer: ByteArray, off: Int, len: Int): Int = super.read(buffer, off, minOf(1, len))
        }
        val text = StringBuilder()
        readDirectStream(bytes) { text.append(it) }
        assertEquals("初🌟末", text.toString())
        for (invalid in listOf(
            byteArrayOf(0xC0.toByte(), 10, 10), "data: [DONE]\n\n".toByteArray(),
            "data: ".plus("x".repeat(1024 * 1024)).toByteArray(),
            "data: {\"choices\":[{\"delta\":{\"content\":\"\\uD800\"}}]}\n\n".toByteArray(),
            "data: {\"choices\":[{\"delta\":{\"content\":\"x\"},\"finish_reason\":\"length\"}]}\n\n".toByteArray(),
        )) expectRefused { readDirectStream(invalid.inputStream()) {} }
    }
}
