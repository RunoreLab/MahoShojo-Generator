package me.colanns.mahoshojo.mobile

import android.content.Context
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteConstraintException
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import android.database.sqlite.SQLiteOpenHelper
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject

private fun String.profileLabel(max: Int): String {
    if (isBlank() || length > max || any { it.isISOControl() }) invalidDirect()
    return trim()
}

/** 与桌面 Profile 一致，只有 loopback 可以免确认明文。不允许在 URL 携带认证参数。 */
internal fun directBase(value: String, allowPublicHttp: Boolean): HttpUrl {
    if (value.length > 2048 || value.any { it.isWhitespace() || it.isISOControl() || it == '\\' } ||
        !Regex("^https?://[^/]", RegexOption.IGNORE_CASE).containsMatchIn(value) ||
        '@' in value.substringAfter("://").substringBefore('/')) invalidDirect()
    val url = value.toHttpUrlOrNull() ?: invalidDirect()
    if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.query != null ||
        url.fragment != null || url.toString().length > 2048) invalidDirect()
    val host = url.host.trimEnd('.')
    if (host.isEmpty() || host == "colanns.me" || host.endsWith(".colanns.me")) {
        throw DirectError("直连不能使用项目域名，请填写供应商自己的接口地址。")
    }
    val octets = url.host.split('.')
    val loopback = url.host == "localhost" || url.host == "::1" ||
        (octets.size == 4 && octets.first() == "127" && octets.all {
            val part = it.toIntOrNull()
            part != null && part in 0..255 && part.toString() == it
        })
    if (!url.isHttps && !loopback && !allowPublicHttp) {
        throw DirectError("非本机的 HTTP 明文连接需要单独确认。")
    }
    if (url.encodedPath.trimEnd('/').endsWith("/chat/completions")) {
        throw DirectError("请填写接口根地址，例如以 /v1 结尾，无需附加 /chat/completions。")
    }
    return url
}

internal class MobileProfile(
    val id: String, val name: String, val base: HttpUrl, val model: String,
    val allowPublicHttp: Boolean, val hasKey: Boolean,
) {
    init {
        if (!directId.matches(id)) invalidDirect()
    }

    val endpoint: HttpUrl = base.newBuilder().addPathSegments("chat/completions").build()

    // 将密钥引用同时绑定到本次保存的 UUID 和目标。即便误恢复其他配置也不能把旧 Key 发往新目标。
    val ref: String
        get() {
            val digest = MessageDigest.getInstance("SHA-256").digest(base.toString().toByteArray())
            val hex = digest.joinToString("") { "%02x".format(it) }
            return "provider:$id:$hex:api-key"
        }

    fun projection() = JSONObject()
        .put("id", id).put("name", name).put("baseUrl", base.toString()).put("model", model)
        .put("hasKey", hasKey).put("allowPublicHttp", allowPublicHttp)
}

/**
 * 单一连接的 PoC。持久化 Profile v1 的 OpenAI-compatible 子集。
 * 对每次派发只保留 UUID 和终态是否已被本机读取。正文和 API Key 都不进这个数据库。
 */
internal class DirectProfiles(context: Context, dbName: String) :
    SQLiteOpenHelper(context, dbName, null, 2, DatabaseErrorHandler {
        // 不能让框架自动删除损坏的占位记录后重新派发。
        throw DirectError("直连记录损坏，已暂停生成。")
    }) {
    private val vault = Vault(context)
    private val file = context.getDatabasePath(dbName)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE profile(
            singleton INTEGER PRIMARY KEY CHECK(singleton=1),
            version INTEGER NOT NULL CHECK(version=1), id TEXT NOT NULL,
            name TEXT NOT NULL, adapter TEXT NOT NULL CHECK(adapter='openai-compatible'),
            base_url TEXT NOT NULL, model_id TEXT NOT NULL, api_key_ref TEXT,
            allow_http INTEGER NOT NULL CHECK(allow_http IN (0,1)),
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""")
        db.execSQL("CREATE TABLE dispatched(id TEXT PRIMARY KEY NOT NULL) WITHOUT ROWID")
        addPendingFlag(db)
    }

    private fun addPendingFlag(db: SQLiteDatabase) {
        // 旧版没有终态记录，不能将历史请求一并当作刚发生的中断。
        db.execSQL("ALTER TABLE dispatched ADD COLUMN pending INTEGER NOT NULL DEFAULT 0 CHECK(pending IN (0,1))")
        db.execSQL("CREATE INDEX unconfirmed ON dispatched(id) WHERE pending=1")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion != 1 || newVersion != 2) throw DirectError("本机直连配置版本不兼容，请更新应用。")
        addPendingFlag(db)
    }

    private fun load(): MobileProfile? {
        return readableDatabase.rawQuery(
            "SELECT id,name,base_url,model_id,allow_http,api_key_ref,adapter,version FROM profile", null
        ).use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            if (cursor.getString(6) != "openai-compatible" || cursor.getInt(7) != 1 ||
                cursor.getInt(4) !in 0..1) invalidDirect()
            val allow = cursor.getInt(4) == 1
            val profile = MobileProfile(
                cursor.getString(0), cursor.getString(1).profileLabel(120),
                directBase(cursor.getString(2), allow), cursor.getString(3).profileLabel(256),
                allow, !cursor.isNull(5)
            )
            if (profile.hasKey && cursor.getString(5) != profile.ref) invalidDirect()
            profile
        }
    }

    fun view(): JSONObject {
        val profile = load()
        val projection = profile?.projection()
        if (profile?.hasKey == true) {
            // 旧密文损坏或 Keystore 暂时不可用时仍允许用户管理配置，不得降级为无密钥请求。
            val available = try { vault.has(profile.ref) } catch (_: VaultError) { false }
            if (!available) projection?.put("hasKey", false)?.put("keyUnavailable", true)
        }
        return JSONObject().put("profile", projection ?: JSONObject.NULL)
    }

    fun requireProfile(id: String): MobileProfile =
        load()?.takeIf { it.id == id } ?: throw DirectError("直连配置已变化，请重新确认连接。")

    fun key(profile: MobileProfile): String? {
        if (!profile.hasKey) return null
        val value = try { vault.read(profile.ref) } catch (_: VaultError) { null }
        return value ?: throw DirectError("本机凭据已不可用，请重新保存连接。")
    }

    fun save(input: JSONObject): JSONObject {
        input.exact("name", "baseUrl", "model", "apiKey", "allowPublicHttp")
        val allow = input.opt("allowPublicHttp") as? Boolean ?: invalidDirect()
        val key = input.opt("apiKey") as? String ?: invalidDirect()
        if (key.length > 8192 || key.any { it !in '!'..'~' }) invalidDirect()
        val profile = MobileProfile(
            UUID.randomUUID().toString(), input.stringField("name", 120).profileLabel(120),
            directBase(input.stringField("baseUrl", 2048), allow),
            input.stringField("model", 256).profileLabel(256), allow, key.isNotEmpty()
        )
        val previous = load()
        val stamp = Instant.now().toString()
        if (profile.hasKey) vault.set(profile.ref, key)
        // 每次保存生成新 ID。先写新密钥，原子替换唯一配置后再撤消旧密钥。
        // 即使存储故障留下无主密文，也没有入口能引用它。
        writableDatabase.execSQL(
            """INSERT OR REPLACE INTO profile(singleton,version,id,name,adapter,base_url,
               model_id,api_key_ref,allow_http,created_at,updated_at)
               VALUES (1,1,?,?,'openai-compatible',?,?,?,?,?,?)""",
            arrayOf<Any?>(profile.id, profile.name, profile.base.toString(), profile.model,
                if (profile.hasKey) profile.ref else null, if (allow) 1 else 0, stamp, stamp)
        )
        if (previous?.hasKey == true) vault.delete(previous.ref)
        return JSONObject().put("profile", profile.projection())
    }

    fun delete(id: String): JSONObject {
        val previous = requireProfile(id)
        if (writableDatabase.delete("profile", "id=?", arrayOf(id)) != 1) invalidDirect()
        if (previous.hasKey) vault.delete(previous.ref)
        return JSONObject().put("profile", JSONObject.NULL)
    }

    fun claim(id: String) {
        try {
            writableDatabase.execSQL("INSERT INTO dispatched(id,pending) VALUES (?,1)", arrayOf(id))
        } catch (_: SQLiteConstraintException) {
            throw DirectError("该请求已经开始过，不能重复发送。")
        }
    }

    fun settle(id: String) {
        try {
            writableDatabase.execSQL("UPDATE dispatched SET pending=0 WHERE id=? AND pending=1", arrayOf(id))
        } catch (_: SQLiteException) {
            // 派发前的占位仍在。空间不足等故障下保留待确认标记，优先交付已经收到的最后一段。
            // 用户手动关闭提醒时仍严格检查写入结果。
        }
    }

    // Direct.call 串行处理。只有当前进程无法再提供正文的请求才计入提醒。
    fun pendingCount(current: String?): Int {
        // 启动时的只读提醒不应为了一个空结果创建配置库。
        if (!file.exists()) return 0
        return readableDatabase.rawQuery(
            "SELECT count(*) FROM dispatched WHERE pending=1 AND id<>?", arrayOf(current ?: "")
        ).use { cursor ->
            check(cursor.moveToFirst())
            cursor.getInt(0)
        }
    }

    fun acknowledge(current: String?, count: Int) {
        if (count <= 0 || count != pendingCount(current)) throw DirectError("直连记录已变化，请重新检查。")
        writableDatabase.execSQL(
            "UPDATE dispatched SET pending=0 WHERE pending=1 AND id<>?", arrayOf(current ?: "")
        )
    }
}
