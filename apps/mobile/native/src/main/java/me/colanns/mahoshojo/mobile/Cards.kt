package me.colanns.mahoshojo.mobile

import android.content.Context
import android.database.Cursor
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.util.JsonReader
import android.util.JsonToken
import java.io.StringReader
import java.nio.CharBuffer
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatterBuilder
import org.json.JSONArray
import org.json.JSONObject

class CardsError internal constructor(message: String) : Exception(message)

private const val CARD_BYTES = 1024 * 1024
private const val PAGE_BYTES = 2 * CARD_BYTES
private val STAMP_FORMAT = DateTimeFormatterBuilder().appendInstant(3).toFormatter()
private val TYPES = setOf("character", "scenario", "history", "questionnaire")
private val FIELDS = setOf(
    "id", "schemaVersion", "storageLocation", "cardType", "title", "data",
    "contentDigest", "provenance", "createdAt", "updatedAt"
)
private val DIGEST = Regex("[a-z0-9][a-z0-9-]{0,31}:[A-Za-z0-9_-]{16,256}")
private val OFFSET = Regex("([+-][0-9]{2})([0-9]{2})$")
private val FRACTION = Regex("(\\.[0-9]{3})[0-9]+")
private fun invalidCard(): Nothing = throw CardsError("本地卡或请求格式无效。")
private fun unavailableCard(): Nothing = throw CardsError("无法确认本地卡状态，请重新载入并检查存储空间。")
private fun tooLarge(): Nothing = throw CardsError("单张本地卡连同回收站信息不能超过 1 MiB。")

private fun cardId(value: Any?): String {
    if (value !is String || value.length !in 1..256 || value.trim() != value ||
        value.contains('\u0000') || !Charsets.UTF_8.newEncoder().canEncode(value)) invalidCard()
    return value
}

private fun milliseconds(text: String): Long {
    // 与 Date.parse 一样只取毫秒精度，同时接受 +0800 与 +08:00。
    val iso = text.replace(OFFSET, "$1:$2").replace(FRACTION, "$1")
    return OffsetDateTime.parse(iso).toInstant().toEpochMilli()
}

// 保留每个顶层字段的原文。JSONObject 往返 data 会把某些大整数转成 Double，改变摘要。
// 此处仅定位顶层分隔符，名称、类型和语法由下方的流式读取器校验。
private fun fieldSlices(text: String): List<String> {
    val fields = ArrayList<String>(12)
    var quoted = false
    var depth = 0
    var start = 0
    var i = 0
    while (i < text.length) {
        val c = text[i++]
        if (quoted && c == '\\') { i++; continue }
        if (c == '"') quoted = !quoted
        if (quoted) continue
        if (depth == 1 && (c == ',' || c == '}')) {
            if (fields.size >= 12) invalidCard()
            fields.add(text.substring(start, i - 1))
            start = i
        }
        when (c) {
            '{', '[' -> {
                if (++depth > 66) invalidCard()
                if (depth == 1) start = i
            }
            '}', ']' -> depth--
        }
    }
    return fields
}

private fun JsonReader.text(): String {
    if (peek() != JsonToken.STRING) invalidCard()
    return nextString()
}

private fun JsonReader.checkProvenance() {
    beginObject()
    val names = mutableSetOf<String>()
    while (hasNext()) {
        val name = nextName()
        if (!names.add(name)) invalidCard()
        if (name == "kind") {
            if (text() !in setOf("unsigned", "signature-unverified", "signature-invalid")) {
                throw CardsError("本地卡不能自行声明官方签名。")
            }
        } else skipValue()
    }
    endObject()
    if ("kind" !in names) invalidCard()
}

private data class Card(
    val record: String, val id: String, val type: String, val updated: Long,
    val deleted: Long?, val fields: Map<String, String>
) {
    val cursor: String get() = "$updated:$id"

    fun transition(tombstone: Boolean, now: Long = System.currentTimeMillis()): String {
        val stamp = STAMP_FORMAT.format(Instant.ofEpochMilli(maxOf(now, updated, deleted ?: updated)))
        return buildString {
            append('{')
            for ((key, raw) in fields) {
                if (key != "updatedAt" && key != "deletedAt") append(raw).append(',')
            }
            append("\"updatedAt\":\"").append(stamp).append('"')
            if (tombstone) append(",\"deletedAt\":\"").append(stamp).append('"')
            append('}')
        }
    }
}

// 领域 schema 和内容摘要由 TS 在桥的交接处校验。原生侧独立校验索引、容量与来源上限。
private fun card(record: String): Card {
    try {
        if (record.length > CARD_BYTES || Charsets.UTF_8.newEncoder().encode(CharBuffer.wrap(record)).remaining() > CARD_BYTES) tooLarge()
        if (!strictLexemes(record)) invalidCard()
        val slices = fieldSlices(record)
        val fields = linkedMapOf<String, String>()
        val values = mutableMapOf<String, String>()
        JsonReader(StringReader(record)).use { reader ->
            reader.beginObject()
            while (reader.hasNext()) {
                val key = reader.nextName()
                if (key in fields || key !in FIELDS && key != "deletedAt" && key != "cloudRef") invalidCard()
                fields[key] = slices[fields.size]
                when (key) {
                    "data", "cloudRef" -> reader.skipValue()
                    "schemaVersion" -> if (reader.peek() != JsonToken.NUMBER || reader.nextInt() != 1) invalidCard()
                    "provenance" -> reader.checkProvenance()
                    else -> values[key] = reader.text()
                }
            }
            reader.endObject()
            if (reader.peek() != JsonToken.END_DOCUMENT || fields.size != slices.size ||
                !fields.keys.containsAll(FIELDS)) invalidCard()
        }
        val type = values.getValue("cardType")
        val title = values.getValue("title")
        if (values["storageLocation"] != "local" || type !in TYPES || title.isBlank() || title.length > 512 ||
            !DIGEST.matches(values.getValue("contentDigest"))) invalidCard()
        val updated = milliseconds(values.getValue("updatedAt"))
        val deleted = values["deletedAt"]?.let(::milliseconds)
        if (updated < milliseconds(values.getValue("createdAt")) || deleted != null && deleted < updated) invalidCard()
        return Card(record, cardId(values["id"]), type, updated, deleted, fields)
    } catch (error: CardsError) {
        throw error
    } catch (_: Exception) {
        invalidCard()
    }
}

private class CardsDatabase(context: Context, name: String) :
    SQLiteOpenHelper(context, name, null, 1, DatabaseErrorHandler { unavailableCard() }) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE cards(
            id TEXT PRIMARY KEY NOT NULL, card_type TEXT NOT NULL, updated_ms INTEGER NOT NULL,
            deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
            record TEXT NOT NULL CHECK(length(CAST(record AS BLOB)) BETWEEN 2 AND 1048576)
        ) WITHOUT ROWID""")
        db.execSQL("CREATE INDEX card_order ON cards(updated_ms DESC, id ASC)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = unavailableCard()
}

private const val COLUMNS = "SELECT id,card_type,updated_ms,deleted,record FROM cards"

private fun Cursor.checkedCard(): Card {
    val item = card(getString(4))
    if (item.id != getString(0) || item.type != getString(1) || item.updated != getLong(2) ||
        (item.deleted != null) != (getInt(3) == 1)) unavailableCard()
    return item
}

private fun SQLiteDatabase.findCard(id: String): Card? =
    rawQuery("$COLUMNS WHERE id=?", arrayOf(id)).use { if (it.moveToFirst()) it.checkedCard() else null }

private fun SQLiteDatabase.saveCard(item: Card) {
    // 预留软删除时间戳，避免刚好达上限的卡片无法放进回收站。
    if (item.record.length > (CARD_BYTES - 128) / 3 &&
        item.transition(true).toByteArray().size > CARD_BYTES) tooLarge()
    // Android 10 的系统 SQLite 可能早于 UPSERT。存在性与墓碑检查已在同一事务中完成。
    execSQL("INSERT OR REPLACE INTO cards(id,card_type,updated_ms,deleted,record) VALUES (?,?,?,?,?)",
        arrayOf<Any>(item.id, item.type, item.updated, if (item.deleted == null) 0 else 1, item.record))
}

private fun SQLiteDatabase.listCards(query: JSONObject): JSONObject {
    if (query.keys().asSequence().any { it !in setOf("limit", "cursor", "cardTypes", "includeDeleted") }) invalidCard()
    val limit = query.opt("limit") as? Number ?: invalidCard()
    if (limit.toInt() !in 1..100 || limit.toDouble() != limit.toInt().toDouble()) invalidCard()
    val where = mutableListOf<String>()
    val args = mutableListOf<String>()
    if (query.has("includeDeleted") && query.opt("includeDeleted") !is Boolean) invalidCard()
    if (!query.optBoolean("includeDeleted")) where.add("deleted=0")
    if (query.has("cardTypes")) {
        val types = query.optJSONArray("cardTypes") ?: invalidCard()
        if (types.length() > TYPES.size) invalidCard()
        for (i in 0 until types.length()) {
            val type = types.opt(i) as? String ?: invalidCard()
            if (type !in TYPES || type in args) invalidCard()
            args.add(type)
        }
        if (args.isNotEmpty()) where.add("card_type IN (" + args.joinToString(",") { "?" } + ")")
    }
    if (query.has("cursor")) {
        val cursor = query.opt("cursor") as? String ?: invalidCard()
        if (cursor.length !in 3..512 || ':' !in cursor) invalidCard()
        val stamp = cursor.substringBefore(':').toLongOrNull() ?: invalidCard()
        val id = cardId(cursor.substringAfter(':'))
        where.add("(updated_ms < ? OR (updated_ms = ? AND id > ?))")
        args.addAll(listOf(stamp.toString(), stamp.toString(), id))
    }
    val clause = if (where.isEmpty()) "" else where.joinToString(" AND ", " WHERE ")
    val sql = "$COLUMNS$clause ORDER BY updated_ms DESC,id ASC LIMIT ?"
    args.add((limit.toInt() + 1).toString())
    val items = JSONArray()
    val result = JSONObject().put("items", items)
    var bytes = result.toString().length
    var last: String? = null
    rawQuery(sql, args.toTypedArray()).use { rows ->
        while (rows.moveToNext()) {
            if (items.length() == limit.toInt()) return result.put("nextCursor", last)
            val item = rows.checkedCard()
            val size = JSONObject.quote(item.record).toByteArray().size + if (last == null) 0 else 1
            val cursorSize = JSONObject.quote(item.cursor).toByteArray().size + 14
            if (bytes + size + cursorSize > PAGE_BYTES) return result.put("nextCursor", last ?: tooLarge())
            bytes += size
            items.put(item.record)
            last = item.cursor
        }
    }
    return result
}

class Cards internal constructor(context: Context, name: String) : AutoCloseable {
    constructor(context: Context) : this(context, "mobile-cards.db")
    private val helper = CardsDatabase(context.applicationContext, name)
    override fun close() = helper.close()

    fun call(operation: String, payload: JSONObject): JSONObject {
        try {
            val db = helper.writableDatabase
            if (operation == "cardList") return db.listCards(payload)
            if (payload.length() != 1) invalidCard()
            val writing = operation == "cardInsert" || operation == "cardPut"
            val input = if (writing) card(payload.opt("record") as? String ?: invalidCard()) else null
            val id = input?.id ?: cardId(payload.opt("id"))
            if (operation == "cardGet") return JSONObject().put("record", db.findCard(id)?.record ?: JSONObject.NULL)
            db.beginTransaction()
            try {
                val old = db.findCard(id)
                val result = JSONObject()
                when (operation) {
                    "cardInsert", "cardPut" -> {
                        val next = requireNotNull(input)
                        val write = operation == "cardPut" || old == null
                        if (write) {
                            if (old?.deleted != null) throw CardsError("该卡已在回收站中，请先显式恢复。")
                            if (old != null && old.updated > next.updated) throw CardsError("卡片已有更新，请重新载入。")
                            db.saveCard(next)
                        }
                        result.put("written", write)
                    }
                    "cardDelete", "cardRestore" -> {
                        val delete = operation == "cardDelete"
                        if (old != null && delete == (old.deleted == null)) db.saveCard(card(old.transition(delete)))
                    }
                    "cardPurge" -> db.delete("cards", "id=? AND deleted=1", arrayOf(id))
                    else -> invalidCard()
                }
                db.setTransactionSuccessful()
                return result
            } finally {
                db.endTransaction()
            }
        } catch (error: CardsError) {
            throw error
        } catch (_: Exception) {
            unavailableCard()
        }
    }
}
