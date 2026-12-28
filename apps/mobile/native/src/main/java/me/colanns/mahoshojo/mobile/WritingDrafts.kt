package me.colanns.mahoshojo.mobile

import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.os.SystemClock
import java.io.File
import org.json.JSONObject

private const val PART_UNITS = 16 * 1024
private const val MAX_UNITS = 4 * 1024 * 1024
private const val DRAFT_CHANGED = "本机随笔草稿已变化，请重新打开随笔。"

internal fun writingPath(context: Context, dbName: String) = File(context.noBackupFilesDir, "$dbName.writing")

internal data class DraftInfo(val id: String, val units: Int, val complete: Boolean) {
    fun projection(active: Boolean, failed: Boolean) = JSONObject()
        .put("requestId", id).put("units", units).put("complete", complete)
        .put("active", active).put("saveFailed", failed)
}

/**
 * 一份用户主动保留的随笔。独立于连接和卡库，只在第一次选择保留时创建。
 * SQLite 事务使正文和长度同步提交。按 UTF-16 游标分段，避免大行超过 CursorWindow。
 */
internal class WritingDrafts(context: Context, dbName: String) :
    SQLiteOpenHelper(context, writingPath(context, dbName).absolutePath, null, 1, DatabaseErrorHandler {
        throw DirectError("随笔草稿损坏，请先保留本机数据。")
    }) {
    private val file = writingPath(context, dbName)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE draft(
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, prompt TEXT NOT NULL,
            units INTEGER NOT NULL CHECK(units BETWEEN 0 AND $MAX_UNITS),
            complete INTEGER NOT NULL CHECK(complete IN (0,1)))""")
        db.execSQL("CREATE TABLE part(position INTEGER PRIMARY KEY, body TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        throw DirectError("随笔草稿版本不兼容，请更新应用。")
    }

    private fun update(action: (SQLiteDatabase) -> Unit) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            action(db)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun info(db: SQLiteDatabase): DraftInfo? = db.rawQuery(
        "SELECT id,units,complete FROM draft WHERE singleton=1", null
    ).use { row ->
        if (!row.moveToFirst()) return@use null
        val id = row.getString(0)
        val units = row.getLong(1)
        val complete = row.getInt(2)
        if (!directId.matches(id) || units !in 0L..MAX_UNITS.toLong() || complete !in 0..1) {
            throw DirectError("随笔草稿信息异常，请保留本机数据。")
        }
        DraftInfo(id, units.toInt(), complete == 1)
    }

    fun inspect(): DraftInfo? = if (file.exists()) info(readableDatabase) else null

    fun begin(id: String, prompt: String) {
        if (!directId.matches(id) || prompt.length !in 1..180_000 || prompt.isBlank()) invalidDirect()
        update { db ->
            if (info(db) != null) throw DirectError("已有一份随笔草稿。请先取回或删除，未发出新请求。")
            db.execSQL("INSERT INTO draft VALUES(1,?,?,0,0)", arrayOf(id, prompt))
        }
    }

    fun save(id: String, offset: Int, output: StringBuilder, complete: Boolean) {
        if (offset !in 0..output.length || output.length > MAX_UNITS) invalidDirect()
        update { db ->
            if (info(db) != DraftInfo(id, offset, false)) throw DirectError(DRAFT_CHANGED)
            var position = offset
            while (position < output.length) {
                var end = minOf(output.length, position + PART_UNITS)
                if (end < output.length && output[end].isLowSurrogate()) end--
                val text = output.substring(position, end)
                check(text.isNotEmpty() && Charsets.UTF_8.newEncoder().canEncode(text))
                db.execSQL("INSERT INTO part VALUES(?,?)", arrayOf(position, text))
                position = end
            }
            db.execSQL("UPDATE draft SET units=?,complete=? WHERE id=?", arrayOf(position, if (complete) 1 else 0, id))
        }
    }

    fun read(id: String, offset: Int): JSONObject {
        val meta = inspect()?.takeIf { it.id == id } ?: throw DirectError(DRAFT_CHANGED)
        if (offset !in 0..meta.units) invalidDirect()
        val data = JSONObject().put("requestId", id).put("offset", offset)
            .put("units", meta.units).put("complete", meta.complete)
        if (offset == 0) readableDatabase.rawQuery(
            "SELECT prompt FROM draft WHERE id=?", arrayOf(id)
        ).use { row ->
            check(row.moveToFirst())
            val prompt = row.getString(0)
            check(prompt.length in 1..180_000 && prompt.isNotBlank())
            data.put("prompt", prompt)
        }
        val chunk = StringBuilder()
        readableDatabase.rawQuery(
            "SELECT position,body FROM part WHERE position>=? ORDER BY position LIMIT 128",
            arrayOf(offset.toString())
        ).use { rows ->
            while (chunk.length < PART_UNITS * 3 && rows.moveToNext()) {
                val text = rows.getString(1)
                check(rows.getLong(0) == (offset + chunk.length).toLong() && text.length in 1..PART_UNITS)
                chunk.append(text)
            }
        }
        check((chunk.isNotEmpty() || offset == meta.units) && offset + chunk.length <= meta.units)
        return data.put("text", chunk.toString())
    }

    fun discard(id: String) {
        if (!file.exists()) throw DirectError(DRAFT_CHANGED)
        update { db ->
            if (db.delete("draft", "id=?", arrayOf(id)) != 1) throw DirectError(DRAFT_CHANGED)
            db.delete("part", null, null)
        }
    }
}

/** 只由对应 Generation 在自己的锁内调用。保留首段，之后按时间或长度增量保存。 */
internal class DraftRecorder(private val drafts: WritingDrafts, private val id: String) {
    private var saved = 0
    private var lastWrite = 0L
    var failed = false
        private set

    fun record(output: StringBuilder, status: String) {
        if (failed) return
        val now = SystemClock.elapsedRealtime()
        if (status == "running" && saved > 0 && output.length - saved < PART_UNITS && now - lastWrite < 500) return
        if (output.length == saved && status != "completed") return
        try {
            drafts.save(id, saved, output, status == "completed")
            saved = output.length
            lastWrite = now
        } catch (_: Exception) {
            // 存储空间不足等故障不能中止原请求、清除已提交的片段或触发重新派发。
            failed = true
        }
    }
}
