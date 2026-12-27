package me.colanns.mahoshojo.mobile

import android.app.Activity
import android.content.Intent
import android.util.Base64
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

private const val MAX_EXPORT = 8 * 1024 * 1024
private val io = Executors.newSingleThreadExecutor()
private data class Pending(val bytes: ByteArray, val reply: (JSONObject) -> Unit)

/** 只接受有界内容和文件名。目的地由系统选择，绝不接受页面提交的原生文件路径。 */
class MobileFiles(private val activity: AppCompatActivity) {
    private var pending: Pending? = null
    private var busy = false
    private val picker = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val task = pending ?: return@registerForActivityResult
        pending = null
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            busy = false
            task.reply(success(JSONObject().put("saved", false)))
            return@registerForActivityResult
        }
        io.execute {
            val response = try {
                require(uri.scheme == "content" && uri.authority != activity.packageName + ".fileprovider")
                val out = activity.contentResolver.openOutputStream(uri, "wt") ?: error("open")
                out.use { it.write(task.bytes) }
                success(JSONObject().put("saved", true))
            } catch (_: Exception) {
                failure("无法写入所选文件，请检查剩余空间和目录权限")
            }
            activity.runOnUiThread { busy = false; task.reply(response) }
        }
    }

    fun begin(operation: String, payload: JSONObject, reply: (JSONObject) -> Unit) {
        if (busy || activity.isFinishing || activity.isDestroyed) {
            reply(failure("请先完成当前文件操作"))
            return
        }
        busy = true
        io.execute {
            try {
                val name = payload.getString("name")
                val mime = payload.getString("mime").substringBefore(';').trim()
                val base64 = payload.getString("base64")
                require(name.length in 1..160 && name.none { it == '/' || it == '\\' || it.isISOControl() })
                require(name != "." && name != ".." && base64.length <= ((MAX_EXPORT + 2) / 3) * 4)
                require(mime in setOf("application/json", "application/zip", "application/octet-stream",
                    "text/plain", "text/markdown", "image/png", "image/jpeg", "image/webp"))
                val bytes = Base64.decode(base64, Base64.NO_WRAP)
                require(bytes.size <= MAX_EXPORT)
                val share = operation == "shareFile"
                val intent = if (share) {
                    val exports = File(activity.cacheDir, "exports")
                    val cutoff = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
                    exports.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { dir ->
                        dir.listFiles()?.forEach { it.delete() }
                        dir.delete()
                    }
                    val dir = File(exports, UUID.randomUUID().toString())
                    check(dir.mkdirs())
                    val file = File(dir, name).apply { writeBytes(bytes) }
                    val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
                    Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                        type = mime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }, "分享作品")
                } else {
                    Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = mime
                        putExtra(Intent.EXTRA_TITLE, name)
                    }
                }
                activity.runOnUiThread {
                    try {
                        check(!activity.isFinishing && !activity.isDestroyed)
                        if (share) {
                            activity.startActivity(intent)
                            busy = false
                            reply(success(JSONObject().put("opened", true)))
                        } else {
                            pending = Pending(bytes, reply)
                            picker.launch(intent)
                        }
                    } catch (_: Exception) {
                        pending = null
                        busy = false
                        reply(failure("无法打开系统文件操作"))
                    }
                }
            } catch (_: Exception) {
                activity.runOnUiThread { busy = false; reply(failure("导出内容或文件名无效，文件上限为 8 MiB")) }
            }
        }
    }
}
