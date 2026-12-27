package me.colanns.mahoshojo.mobile

import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.util.JsonReader
import android.util.JsonToken
import java.io.StringReader
import java.nio.CharBuffer
import org.json.JSONObject

class LocalStoreError internal constructor(val code: String) : Exception(code)

private const val MAX_BYTES = 4 * 1024 * 1024
private const val MAX_REVISION = 9_007_199_254_740_991L
private const val RPG_SCHEMA = 2

private fun invalid(): Nothing = throw LocalStoreError("rpg-invalid")
private fun unavailable(): Nothing = throw LocalStoreError("rpg-unavailable")

private fun JSONObject.integer(field: String): Long {
    val number = opt(field) as? Number ?: invalid()
    val value = number.toLong()
    if (value.toDouble() != number.toDouble() || value !in 0..MAX_REVISION) invalid()
    return value
}

// Android JsonReader 在非宽松模式下仍接受 TRUE、1.、非法转义及原始控制字符。
// 保留流式解析器检查结构，此处仅补其与 JSON.parse 的词法差异。
internal fun strictLexemes(text: String): Boolean {
    var quoted = false
    var i = 0
    while (i < text.length) {
        val c = text[i++]
        if (c == '"') {
            quoted = !quoted
        } else if (quoted) {
            if (c < ' ') return false
            if (c != '\\') continue
            when (text.getOrNull(i++)) {
                '\\', '"', '/', 't', 'b', 'n', 'r', 'f' -> Unit
                'u' -> repeat(4) {
                    val hex = text.getOrNull(i++) ?: return false
                    if (hex !in '0'..'9' && hex !in 'a'..'f' && hex !in 'A'..'F') return false
                }
                else -> return false
            }
        } else {
            when (c) {
                '.', 'E' -> {
                    if (c == '.' && (i == text.length || text[i] !in '0'..'9')) return false
                    if (c == 'E' && (i < 2 || text[i - 2] !in '0'..'9')) return false
                }
                '\uFEFF', in 'A'..'Z' -> return false
            }
        }
    }
    return !quoted
}

// 对应 contracts/rpg 的存档信封。只验证一份 JSON 对象并保留原文，游戏规则由 domain 处理。
private fun validDocument(text: String): Boolean {
    if (text.length !in 2..MAX_BYTES || !strictLexemes(text)) return false
    return try {
        if (Charsets.UTF_8.newEncoder().encode(CharBuffer.wrap(text)).remaining() > MAX_BYTES) return false
        JsonReader(StringReader(text)).use { reader ->
            if (reader.peek() != JsonToken.BEGIN_OBJECT) return false
            reader.skipValue()
            reader.peek() == JsonToken.END_DOCUMENT
        }
    } catch (_: Exception) {
        false
    }
}

private const val CREATE_RPG = """CREATE TABLE rpg_storage (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    revision INTEGER NOT NULL CHECK(typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
    document TEXT,
    CHECK((revision = 0 AND document IS NULL) OR
          (revision > 0 AND typeof(document) = 'text' AND length(CAST(document AS BLOB)) BETWEEN 2 AND 4194304))
)"""

// Android 默认的损坏处理会删除数据库。此处保留原文件，让上层提示恢复。
internal class RpgDatabase(context: Context, name: String) : SQLiteOpenHelper(
    context, name, null, RPG_SCHEMA, DatabaseErrorHandler { unavailable() }
) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(CREATE_RPG)
        db.execSQL("INSERT INTO rpg_storage VALUES (1, 0, NULL)")
    }

    // 迁移演练用的 v1 仅有 singleton/document。SQLiteOpenHelper 会把整个升级包在事务里。
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion != 1 || newVersion != RPG_SCHEMA) unavailable()
        // 防止 user_version 损坏时将已有修订号的新版误判为 v1，造成修订回退。
        db.rawQuery("PRAGMA table_info(rpg_storage)", null).use { columns ->
            val names = buildList { while (columns.moveToNext()) add(columns.getString(1)) }
            if (names != listOf("singleton", "document")) unavailable()
        }
        db.execSQL("ALTER TABLE rpg_storage RENAME TO rpg_storage_v1")
        db.execSQL(CREATE_RPG)
        db.execSQL("""INSERT INTO rpg_storage SELECT singleton,
            CASE WHEN document IS NULL THEN 0 ELSE 1 END, document FROM rpg_storage_v1""")
        snapshot(db)
        db.execSQL("DROP TABLE rpg_storage_v1")
    }

    override fun onOpen(db: SQLiteDatabase) {
        db.rawQuery("SELECT type, sql FROM sqlite_master WHERE tbl_name='rpg_storage' COLLATE NOCASE", null)
            .use { schema ->
                if (schema.count != 1 || !schema.moveToFirst() || schema.getString(0) != "table" ||
                    schema.getString(1) != CREATE_RPG) unavailable()
            }
    }
}

// 仅在同一数据库事务中调用。4 MiB 存档可能超过 CursorWindow，正文用标量查询读取。
private fun snapshot(db: SQLiteDatabase): JSONObject {
    val revision = db.compileStatement("""SELECT revision FROM rpg_storage WHERE singleton=1
        AND (SELECT count(*) FROM rpg_storage)=1
        AND typeof(revision)='integer' AND revision BETWEEN 0 AND 9007199254740991
        AND ((revision=0 AND document IS NULL) OR (revision>0 AND typeof(document)='text'
        AND length(CAST(document AS BLOB)) BETWEEN 2 AND 4194304))""").use { it.simpleQueryForLong() }
    val result = JSONObject().put("version", 1).put("revision", revision)
    if (revision == 0L) return result.put("document", JSONObject.NULL)
    val document = db.compileStatement("SELECT document FROM rpg_storage WHERE singleton=1")
        .use { it.simpleQueryForString() } ?: unavailable()
    if (!validDocument(document)) unavailable()
    return result.put("document", document)
}

class LocalStore internal constructor(private val helper: RpgDatabase) : AutoCloseable {
    internal constructor(context: Context, name: String) : this(RpgDatabase(context.applicationContext, name))
    constructor(context: Context) : this(context, "mobile-rpg.db")

    override fun close() = helper.close()

    fun call(operation: String, payload: JSONObject): JSONObject {
        if (payload.integer("version") != 1L) invalid()
        val expected: Long?
        val document: String?
        when (operation) {
            "rpgRead" -> {
                if (payload.length() != 1) invalid()
                expected = null
                document = null
            }
            "rpgWrite" -> {
                if (payload.length() != 3) invalid()
                expected = payload.integer("expectedRevision")
                document = payload.opt("document") as? String ?: invalid()
                if (expected >= MAX_REVISION || !validDocument(document)) invalid()
            }
            else -> invalid()
        }
        try {
            val db = helper.writableDatabase
            db.beginTransaction()
            try {
                // 旧行丢失、损坏时禁止用新的有效 JSON 悄悄覆盖。
                val before = snapshot(db)
                val result = if (expected == null) before else {
                    val count = db.compileStatement("""UPDATE rpg_storage SET revision=revision+1,
                        document=? WHERE singleton=1 AND revision=?""").use {
                        it.bindString(1, requireNotNull(document))
                        it.bindLong(2, expected)
                        it.executeUpdateDelete()
                    }
                    if (count != 1) throw LocalStoreError("rpg-conflict")
                    JSONObject().put("version", 1).put("revision", expected + 1)
                }
                db.setTransactionSuccessful()
                return result
            } finally {
                db.endTransaction()
            }
        } catch (error: LocalStoreError) {
            throw error
        } catch (_: Exception) {
            unavailable()
        }
    }
}
