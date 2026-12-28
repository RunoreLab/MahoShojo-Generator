package me.colanns.mahoshojo.mobile

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

private val io = Executors.newSingleThreadExecutor()

/** 每次打开选择器都有独立的注册键。Activity 重建后不重新注册旧键，也不复用重试前的键。 */
internal class ExportPicker(private val registry: ActivityResultRegistry, private val lifecycle: Lifecycle) :
    DefaultLifecycleObserver {
    private var current: String? = null
    private var launcher: ActivityResultLauncher<Intent>? = null

    init { lifecycle.addObserver(this) }

    override fun onDestroy(owner: LifecycleOwner) {
        current = null
        launcher?.unregister()
        launcher = null
    }

    fun choose(intent: Intent, callback: (ActivityResult) -> Unit) {
        check(current == null && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
        val attempt = "maho-export-" + UUID.randomUUID()
        current = attempt
        try {
            val registration = registry.register(attempt, ActivityResultContracts.StartActivityForResult()) { result ->
                if (current != attempt) return@register
                current = null
                // 等 registry 从已启动队列移除这次请求，再解除注册，避免积累无用的请求码。
                val completed = launcher
                launcher = null
                Handler(Looper.getMainLooper()).post { completed?.unregister() }
                callback(result)
            }
            launcher = registration
            registration.launch(intent)
        } catch (error: Exception) {
            current = null
            launcher?.unregister()
            launcher = null
            throw error
        }
    }
}

internal fun ExportDraft.completeSelection(
    id: String, retry: Boolean, result: ActivityResult, packageName: String,
    writeBytes: (Uri, ByteArray) -> Unit,
): Boolean {
    val uri = result.data?.data
    if (result.resultCode == Activity.RESULT_CANCELED && uri == null && result.data?.clipData == null) {
        // 首次主动取消时原页面还持有正文；恢复流程中暂存可能是唯一副本。
        if (!retry) discard(id)
        return false
    }
    require(result.resultCode == Activity.RESULT_OK && uri != null)
    val authority = uri.authority?.substringAfterLast('@')
    require(uri.scheme == "content" && !authority.isNullOrBlank() &&
        !authority.equals(packageName + ".fileprovider", ignoreCase = true))
    write(id) { bytes -> writeBytes(uri, bytes) }
    return true
}

private typealias FileReply = (JSONObject) -> Unit

/** 只接受有界内容和文件名。目的地由系统选择，绝不接受页面提交的原生文件路径。 */
class MobileFiles(private val activity: AppCompatActivity) {
    // Activity 构造时尚未 attach，取路径与注册选择器都延迟到首次调用。
    private val drafts by lazy { ExportDraft(File(activity.noBackupFilesDir, "mobile-export-v1")) }
    private val picker by lazy { ExportPicker(activity.activityResultRegistry, activity.lifecycle) }
    private var busy = false

    private fun alive() = !activity.isFinishing && !activity.isDestroyed && !activity.isChangingConfigurations &&
        (activity as? MobileOwner)?.screen?.interrupted != true

    private fun finish(reply: FileReply, result: JSONObject) {
        activity.runOnUiThread {
            busy = false
            if (alive()) reply(result)
        }
    }

    private fun id(payload: JSONObject): String {
        if (payload.length() != 1) throw ExportError("导出编号无效")
        return payload.opt("id") as? String ?: throw ExportError("导出编号无效")
    }

    private fun select(ticket: ExportTicket, retry: Boolean, reply: FileReply) {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = ticket.mime
            putExtra(Intent.EXTRA_TITLE, ticket.name)
        }
        activity.runOnUiThread {
            try {
                check(alive())
                picker.choose(intent) { result ->
                    if (!alive()) return@choose
                    io.execute {
                        val response = try {
                            val saved = drafts.completeSelection(ticket.id, retry, result, activity.packageName) { uri, bytes ->
                                val out = activity.contentResolver.openOutputStream(uri, "wt") ?: error("open")
                                out.use { it.write(bytes) }
                            }
                            success(JSONObject().put("saved", saved))
                        } catch (_: Exception) {
                            failure("未确认导出完成，请先检查目标文件，再处理本机暂存")
                        }
                        finish(reply, response)
                    }
                }
            } catch (_: Exception) {
                finish(reply, failure("无法打开系统文件选择器，内容已暂存，可重新选择位置"))
            }
        }
    }

    private fun share(data: ExportData, reply: FileReply) {
        val exports = File(activity.cacheDir, "exports")
        val cutoff = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
        exports.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { dir ->
            dir.listFiles()?.forEach { it.delete() }
            dir.delete()
        }
        val dir = File(exports, UUID.randomUUID().toString())
        check(dir.mkdirs())
        val file = File(dir, data.name).apply { writeBytes(data.bytes) }
        val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
        val intent = Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
            type = data.mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }, "分享作品")
        activity.runOnUiThread {
            try {
                check(alive())
                activity.startActivity(intent)
                finish(reply, success(JSONObject().put("opened", true)))
            } catch (_: Exception) {
                finish(reply, failure("无法打开系统分享"))
            }
        }
    }

    fun begin(operation: String, payload: JSONObject, reply: FileReply) {
        if (busy || !alive()) {
            reply(failure("请先完成当前文件操作"))
            return
        }
        busy = true
        io.execute {
            try {
                when (operation) {
                    "exportFile" -> select(drafts.stage(ExportData.parse(payload)), false, reply)
                    "retryExport" -> select(drafts.ticket(id(payload)), true, reply)
                    "discardExport" -> {
                        drafts.discard(id(payload))
                        finish(reply, success(JSONObject().put("discarded", true)))
                    }
                    "pendingExport" -> {
                        require(payload.length() == 0)
                        finish(reply, success(JSONObject().put("pending", drafts.inspect() ?: JSONObject.NULL)))
                    }
                    "shareFile" -> share(ExportData.parse(payload), reply)
                    else -> throw ExportError("无效的文件操作")
                }
            } catch (error: ExportError) {
                finish(reply, failure(error.message ?: "无法处理导出文件"))
            } catch (_: Exception) {
                finish(reply, failure("本机文件操作未完成，请检查暂存和设备剩余空间"))
            }
        }
    }
}
