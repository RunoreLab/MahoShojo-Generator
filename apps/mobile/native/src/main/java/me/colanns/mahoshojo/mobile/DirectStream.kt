package me.colanns.mahoshojo.mobile

import android.util.JsonReader
import android.util.JsonToken
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.StringReader
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException

private const val FRAME_LIMIT = 1024 * 1024
private const val WIRE_LIMIT = 24 * 1024 * 1024
private const val CONTENT_LIMIT = 4 * 1024 * 1024
private const val INVALID_STREAM = "供应商返回的流格式无效，已停止读取。"
private const val UPSTREAM_ERROR = "供应商在生成中返回错误，请检查连接和模型设置。"
private const val SIZE_ERROR = "供应商返回的内容超出本机限制，已停止读取。"

private fun malformed(): Nothing = throw DirectError(INVALID_STREAM)

/** 字节级识别 CR、LF、CRLF，完整取出一行后才解码；限制针对解压后的流。 */
internal fun readDirectStream(source: InputStream, emit: (String) -> Unit) {
    val bytes = ByteArray(8192)
    val line = ByteArrayOutputStream()
    val data = StringBuilder()
    val decoder = Charsets.UTF_8.newDecoder()
    var skipLF = false
    var firstLine = true
    var wire = 0
    var frame = 0
    var content = 0
    var meaningful = false
    var errorEvent = false

    fun dispatch(): Boolean {
        if (errorEvent) throw DirectError(UPSTREAM_ERROR)
        if (data.isEmpty()) return false
        val event = data.toString()
        data.clear()
        if (event.trim() == "[DONE]") {
            if (!meaningful) throw DirectError("供应商未返回可用正文。")
            return true
        }
        val choice = try {
            parseChunk(event)
        } catch (failure: DirectError) {
            throw failure
        } catch (_: Exception) {
            // 解析异常可能包含服务商回显的原始数据。
            malformed()
        }
        if (choice.text.isNotEmpty()) {
            if (!Charsets.UTF_8.newEncoder().canEncode(choice.text)) malformed()
            content += choice.text.toByteArray().size
            if (content > CONTENT_LIMIT) throw DirectError(SIZE_ERROR)
            if (!meaningful && choice.text.isNotBlank()) meaningful = true
            emit(choice.text)
        }
        when (choice.finish) {
            null, "stop" -> Unit
            "length" -> throw DirectError("供应商达到输出上限，已保留部分正文。")
            "content_filter" -> throw DirectError("供应商中止了本次生成，已保留收到的正文。")
            else -> throw DirectError("供应商没有按普通文本方式完成生成。")
        }
        return false
    }

    fun consumeLine(): Boolean {
        frame += line.size() + 1
        if (frame > FRAME_LIMIT) throw DirectError(SIZE_ERROR)
        val decoded = try {
            decoder.decode(ByteBuffer.wrap(line.toByteArray())).toString()
        } catch (_: CharacterCodingException) {
            malformed()
        }
        line.reset()
        val text = if (firstLine) decoded.removePrefix("\uFEFF") else decoded
        firstLine = false
        if (text.isEmpty()) {
            frame = 0
            return dispatch()
        }
        val field = text.substringBefore(':')
        val value = text.substringAfter(':', "").removePrefix(" ")
        if (field == "event" && value == "error") errorEvent = true
        if (field == "data") {
            if (data.isNotEmpty()) data.append('\n')
            data.append(value)
        }
        return false
    }

    while (true) {
        val size = source.read(bytes)
        if (size == -1) break
        wire += size
        if (wire > WIRE_LIMIT) throw DirectError(SIZE_ERROR)
        var from = 0
        for (i in 0 until size) {
            val octet = bytes[i].toInt()
            val continuation = skipLF && octet == 10
            skipLF = octet == 13
            if (octet == 13 || octet == 10) {
                line.write(bytes, from, i - from)
                from = i + 1
                if (!continuation && consumeLine()) return
            }
        }
        line.write(bytes, from, size - from)
        if (line.size() > FRAME_LIMIT) throw DirectError(SIZE_ERROR)
    }
    if (line.size() > 0 && consumeLine()) return
    if (!dispatch()) throw DirectError("供应商连接提前结束，已保留收到的正文，无法确认生成完成。")
}

private data class Choice(val text: String = "", val finish: String? = null)

private fun JsonReader.optionalText(): String? = when (peek()) {
    JsonToken.STRING -> nextString()
    JsonToken.NULL -> { nextNull(); null }
    else -> malformed()
}

private inline fun JsonReader.fields(block: (String) -> Unit) {
    beginObject()
    val names = mutableSetOf<String>()
    while (hasNext()) {
        val name = nextName()
        if (names.size >= 128 || !names.add(name)) malformed()
        block(name)
    }
    endObject()
}

/** 只接受普通文本首个候选。工具调用、上游 error、未知终态不会成为成功正文。 */
private fun parseChunk(text: String): Choice = JsonReader(StringReader(text)).use { reader ->
    var recognized = false
    var delta = ""
    var finish: String? = null
    reader.fields { field ->
        when (field) {
            "error" -> {
                if (reader.peek() != JsonToken.NULL) throw DirectError(UPSTREAM_ERROR)
                reader.nextNull()
            }
            "usage" -> { recognized = true; reader.skipValue() }
            "choices" -> {
                recognized = true
                reader.beginArray()
                if (reader.hasNext()) {
                    reader.fields { key ->
                        when (key) {
                            "delta" -> reader.fields { part ->
                                if (part == "content") delta = reader.optionalText().orEmpty()
                                else reader.skipValue()
                            }
                            "finish_reason" -> finish = reader.optionalText()
                            else -> reader.skipValue()
                        }
                    }
                    if (reader.hasNext()) malformed()
                }
                reader.endArray()
            }
            else -> reader.skipValue()
        }
    }
    if (!recognized || reader.peek() != JsonToken.END_DOCUMENT) malformed()
    Choice(delta, finish)
}
