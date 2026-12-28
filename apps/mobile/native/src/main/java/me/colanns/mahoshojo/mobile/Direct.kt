package me.colanns.mahoshojo.mobile

import android.content.Context
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject

/** 桥只允许透传此异常的固定文案，永远不要显示底层异常、响应体或请求头。 */
class DirectError internal constructor(message: String) : Exception(message)

internal fun invalidDirect(): Nothing = throw DirectError("直连参数无效，请检查连接设置和输入。")

internal fun JSONObject.exact(vararg fields: String) {
    if (length() != fields.size || fields.any { !has(it) }) invalidDirect()
}

internal fun JSONObject.stringField(field: String, limit: Int): String {
    val value = opt(field) as? String ?: invalidDirect()
    if (value.length > limit || value.isBlank() || !Charsets.UTF_8.newEncoder().canEncode(value)) invalidDirect()
    return value
}

internal val directId = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")

private fun JSONObject.id(field: String): String =
    stringField(field, 36).also { if (!directId.matches(it)) invalidDirect() }

/**
 * Android 文本直连。宿主在应用进程中持有一个实例。
 * 只保留最近一份有界正文；页面重建可按 UTF-16 游标重读，不能从断点重新发起计费请求。
 */
class Direct internal constructor(context: Context, dbName: String) {
    constructor(context: Context) : this(context, "mobile-direct.db")

    private val profiles = DirectProfiles(context.applicationContext, dbName)
    private val drafts = WritingDrafts(context.applicationContext, dbName)
    private var current: Generation? = null

    private val client = OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .authenticator(Authenticator.NONE)
        .proxyAuthenticator(Authenticator.NONE)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .connectTimeout(0, TimeUnit.MILLISECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(0, TimeUnit.MILLISECONDS)
        .callTimeout(0, TimeUnit.MILLISECONDS)
        // 守住服务端返回 Retry-After: 0 等 follow-up 路径，重试须由用户另开请求。
        .addNetworkInterceptor { chain ->
            val once = chain.request().tag(AtomicBoolean::class.java)
            if (once?.compareAndSet(false, true) != true) throw IOException("Direct replay refused")
            chain.proceed(chain.request())
        }
        .build()

    @Synchronized
    fun call(operation: String, payload: JSONObject): JSONObject {
        return when (operation) {
            "directProfile" -> {
                payload.exact()
                profiles.view()
            }
            "directSave" -> {
                requireIdle()
                profiles.save(payload)
            }
            "directDelete" -> {
                requireIdle()
                payload.exact("profileId")
                profiles.delete(payload.id("profileId"))
            }
            "directCurrent" -> {
                payload.exact()
                JSONObject().put("requestId", current?.id ?: JSONObject.NULL)
            }
            "directPending" -> {
                payload.exact()
                JSONObject().put("count", profiles.pendingCount(current?.id))
            }
            "directAcknowledge" -> {
                payload.exact("count")
                profiles.acknowledge(current?.id, payload.opt("count") as? Int ?: invalidDirect())
                JSONObject().put("count", 0)
            }
            "writingInspect" -> {
                payload.exact()
                val meta = drafts.inspect()
                val task = current?.takeIf { it.id == meta?.id }
                val draft = meta?.projection(task?.running() == true, task?.draftFailed() == true)
                JSONObject().put("draft", draft ?: JSONObject.NULL)
            }
            "writingRead", "writingDiscard" -> {
                val id = payload.id("requestId")
                if (current?.let { it.id == id && it.running() } == true) {
                    throw DirectError("草稿正在保存，请先查看或停止最近一次生成。")
                }
                if (operation == "writingRead") {
                    payload.exact("requestId", "offset")
                    drafts.read(id, payload.opt("offset") as? Int ?: invalidDirect())
                } else {
                    payload.exact("requestId")
                    drafts.discard(id)
                    JSONObject().put("discarded", id)
                }
            }
            "directStart" -> {
                requireIdle()
                val fields = mutableListOf("profileId", "requestId", "messages")
                val keep = payload.has("keepWritingDraft")
                if (keep) {
                    fields.add("keepWritingDraft")
                    if (payload.opt("keepWritingDraft") != true) invalidDirect()
                }
                val timeout = if (payload.has("timeoutSeconds")) {
                    fields.add("timeoutSeconds")
                    (payload.opt("timeoutSeconds") as? Int)?.takeIf { it in 1..86_400 } ?: invalidDirect()
                } else null
                payload.exact(*fields.toTypedArray())
                val id = payload.id("requestId")
                val profile = profiles.requireProfile(payload.id("profileId"))
                val messages = payload.optJSONArray("messages") ?: invalidDirect()
                val body = chatBody(profile.model, messages)
                val prompt = if (keep) {
                    val message = messages.optJSONObject(0) ?: invalidDirect()
                    if (messages.length() != 1 || message.opt("role") != "user") invalidDirect()
                    message.stringField("content", 180_000)
                } else null
                val request = Request.Builder()
                    .url(profile.endpoint)
                    .post(body)
                    .header("Accept", "text/event-stream")
                    .tag(AtomicBoolean::class.java, AtomicBoolean())
                profiles.key(profile)?.let { request.header("Authorization", "Bearer $it") }
                val recorder = if (keep) DraftRecorder(drafts, id) else null
                // 每个 Call 独立计时，涵盖连接、等待首帧和读取正文。WebView 重建、切换页面都不会重置时限。
                val call = client.newCall(request.build())
                if (timeout != null) call.timeout().timeout(timeout.toLong(), TimeUnit.SECONDS)
                val task = Generation(id, call, recorder)
                // 在发送前持久占位。即使进程死于发送与响应之间，也不能重新派发原 ID。
                profiles.claim(id)
                if (prompt != null) try {
                    drafts.begin(id, prompt)
                } catch (error: Exception) {
                    // 必须先保存输入再派发。保留防重 ID，用户要求保留的草稿不可静默降级。
                    profiles.settle(id)
                    if (error is DirectError) throw error
                    throw DirectError("无法创建随笔草稿，请检查空间。未发出新请求。")
                }
                current = task
                task.start()
                JSONObject().put("requestId", id)
            }
            "directCancel" -> {
                payload.exact("requestId")
                val task = requireTask(payload)
                task.cancel()
                // 用户已主动停止本机请求。界面仍提示上游可能已处理、计费。
                profiles.settle(task.id)
                JSONObject().put("requestId", task.id)
            }
            "directPoll" -> {
                payload.exact("requestId", "offset")
                val offset = payload.opt("offset") as? Number ?: invalidDirect()
                if (offset.toDouble() != offset.toInt().toDouble()) invalidDirect()
                val task = requireTask(payload)
                val frame = task.poll(offset.toInt())
                // 完整读取终态前结束应用，下次启动仍应告知用户结果未知。
                if (frame.getString("status") != "running") profiles.settle(task.id)
                frame
            }
            else -> invalidDirect()
        }
    }

    @Synchronized
    internal fun close() {
        current?.cancel()
        drafts.close()
        profiles.close()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
    }

    private fun requireIdle() {
        if (current?.running() == true) throw DirectError("请先等待直连生成结束或停止当前请求。")
    }

    private fun requireTask(payload: JSONObject): Generation {
        val id = payload.id("requestId")
        return current?.takeIf { it.id == id }
            ?: throw DirectError("本次直连记录已不可用，请检查已保存的正文。系统不会自动重新生成。")
    }
}

private const val MAX_REQUEST_BYTES = 1024 * 1024

private fun chatBody(model: String, messages: JSONArray): RequestBody {
    if (messages.length() !in 1..256) invalidDirect()
    val safe = JSONArray()
    var units = 0
    for (index in 0 until messages.length()) {
        val message = messages.optJSONObject(index) ?: invalidDirect()
        message.exact("role", "content")
        val role = message.stringField("role", 9)
        if (role != "system" && role != "user" && role != "assistant") invalidDirect()
        val text = message.stringField("content", MAX_REQUEST_BYTES - units)
        units += text.length
        safe.put(JSONObject().put("role", role).put("content", text))
    }
    val bytes = JSONObject().put("model", model).put("stream", true).put("messages", safe)
        .toString().toByteArray(Charsets.UTF_8)
    if (bytes.size > MAX_REQUEST_BYTES) throw DirectError("直连输入超过 1 MiB，请缩短内容。")
    return object : RequestBody() {
        override fun contentType() = "application/json; charset=utf-8".toMediaType()
        override fun contentLength() = bytes.size.toLong()
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
    }
}

private const val NETWORK_ERROR = "直连请求中断，供应商可能已处理请求。请检查连接后决定是否重新生成。"
private const val BATCH_UNITS = 16 * 1024

private class Generation(val id: String, call: Call, private val draft: DraftRecorder?) : Callback {
    private var active: Call? = call
    private val output = StringBuilder()
    private var status = "running"
    private var error: String? = null

    @Synchronized fun running() = status == "running"
    @Synchronized fun draftFailed() = draft?.failed == true

    @Synchronized fun start() {
        try {
            active?.enqueue(this)
        } catch (_: Exception) {
            finish("failed", NETWORK_ERROR)
        }
    }

    fun cancel() {
        val request = synchronized(this) {
            val pending = active
            finish("cancelled")
            pending
        }
        request?.cancel()
    }

    @Synchronized fun poll(offset: Int): JSONObject {
        if (offset !in 0..output.length || (offset < output.length && output[offset].isLowSurrogate())) {
            invalidDirect()
        }
        var end = minOf(output.length, offset + BATCH_UNITS)
        if (end < output.length && output[end].isLowSurrogate()) end--
        return JSONObject()
            .put("requestId", id)
            .put("text", output.substring(offset, end))
            .put("status", if (end == output.length) status else "running")
            .apply { if (end == output.length && error != null) put("error", error) }
    }

    @Synchronized private fun finish(state: String, reason: String? = null) {
        if (!running()) return
        status = state
        error = reason
        draft?.record(output, status)
        // 完成后不持有 Call 中的 Authorization 头或用户输入。
        active = null
    }

    private fun fail(call: Call, message: String? = NETWORK_ERROR) {
        // OkHttp 的整次调用超时会取消 Call。手动停止先写入 cancelled，后到的回调不能覆盖终态。
        val timedOut = call.isCanceled() && call.timeout().timeoutNanos() > 0
        finish("failed", if (timedOut) "已达到本机直连时限，停止等待。服务商可能仍在处理或已计费。" else message)
    }

    override fun onFailure(call: Call, e: IOException) = fail(call)

    override fun onResponse(call: Call, response: Response) {
        try {
            response.use {
                if (!running()) return
                if (!it.isSuccessful) throw DirectError(when (it.code) {
                    in 300..399 -> "供应商返回重定向，已拒绝跟随。请直接配置最终地址。"
                    401, 403 -> "供应商拒绝授权，请检查密钥和模型权限。"
                    429 -> "供应商限流或余额不足，请稍后检查。"
                    else -> "供应商未接受请求，请检查地址、模型和输入。"
                })
                if (!it.header("Content-Type")?.substringBefore(';')?.trim().equals("text/event-stream", true)) {
                    throw DirectError("供应商未返回 SSE 流，请检查接口类型与地址。")
                }
                readDirectStream(it.body.byteStream()) { delta ->
                    synchronized(this) {
                        if (!running()) throw IOException("cancelled")
                        output.append(delta)
                        draft?.record(output, status)
                    }
                }
            }
            finish("completed")
        } catch (failure: DirectError) {
            fail(call, failure.message)
        } catch (_: Exception) {
            fail(call)
        }
    }
}
