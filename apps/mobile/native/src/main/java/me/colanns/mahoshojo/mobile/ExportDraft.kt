package me.colanns.mahoshojo.mobile

import android.util.Base64
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.security.DigestInputStream
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

internal const val MAX_EXPORT = 8 * 1024 * 1024
private const val EXPORT_MAGIC = 0x4d534501 // MSE，暂存格式 v1
private val exportId = Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
private val exportTypes = setOf(
    "application/json", "application/zip", "application/octet-stream",
    "text/plain", "text/markdown", "image/png", "image/jpeg", "image/webp"
)

internal class ExportError(message: String) : Exception(message)

internal data class ExportData(val name: String, val mime: String, val bytes: ByteArray) {
    init {
        require(name.length in 1..160 && name != "." && name != "..")
        require(name.none { it == '/' || it == '\\' || it.isISOControl() } && Charsets.UTF_8.newEncoder().canEncode(name))
        require(mime in exportTypes && bytes.size <= MAX_EXPORT)
    }

    companion object {
        fun parse(payload: JSONObject): ExportData {
            try {
                require(payload.length() == 3)
                val name = payload.get("name") as String
                val mime = (payload.get("mime") as String).substringBefore(';').trim()
                val base64 = payload.get("base64") as String
                require(base64.length <= ((MAX_EXPORT + 2) / 3) * 4 && base64.length % 4 == 0)
                // Android 解码器会跳过非字母表字符。直接检查输入，避免为大归档再生成一份 Base64。
                val padding = when {
                    base64.endsWith("==") -> 2
                    base64.endsWith("=") -> 1
                    else -> 0
                }
                for (index in 0 until base64.length - padding) {
                    val c = base64[index]
                    require(c in 'A'..'Z' || c in 'a'..'z' || c in '0'..'9' || c == '+' || c == '/')
                }
                return ExportData(name, mime, Base64.decode(base64, Base64.NO_WRAP))
            } catch (_: Exception) {
                throw ExportError("导出内容或文件名无效，文件上限为 8 MiB")
            }
        }
    }
}

internal data class ExportTicket(val id: String, val name: String, val mime: String, val byteLength: Int) {
    fun projection() = JSONObject().put("id", id).put("name", name).put("mime", mime)
        .put("byteLength", byteLength).put("unreadable", false)
}

/**
 * 全部操作由进程内唯一的文件执行器串行调度。目标 URI 从不落盘。
 * 按原始字节、名称和类型整体封存，只在文件同步、原子改名并通过完整性检查后打开选择器。
 */
internal class ExportDraft(private val directory: File) {
    private fun pending(): File? {
        if (!directory.exists()) return null
        val files = directory.listFiles() ?: throw ExportError("无法读取本机导出暂存")
        // 尚未原子发布的临时文件不可能已打开过系统选择器。
        files.filter { it.extension == "writing" }.forEach { it.delete() }
        val staged = files.filter { it.extension == "pending" }
        check(staged.size <= 1)
        return staged.firstOrNull()?.also { check(exportId.matches(it.nameWithoutExtension)) }
    }

    private fun requireFile(id: String): File {
        return pending()?.takeIf { it.nameWithoutExtension == id }
            ?: throw ExportError("待导出的文件已变化，请重新查看")
    }

    fun stage(data: ExportData): ExportTicket {
        if (pending() != null) throw ExportError("还有未完成的导出，请先恢复或丢弃暂存")
        check(directory.isDirectory || directory.mkdirs())
        val id = UUID.randomUUID().toString()
        val tmp = File(directory, "$id.writing")
        val file = File(directory, "$id.pending")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            FileOutputStream(tmp).use { stream ->
                val sink = DigestOutputStream(stream.buffered(), digest)
                val out = DataOutputStream(sink)
                out.writeInt(EXPORT_MAGIC)
                out.writeUTF(id)
                out.writeUTF(data.name)
                out.writeUTF(data.mime)
                out.writeInt(data.bytes.size)
                out.write(data.bytes)
                sink.on(false)
                out.write(digest.digest())
                out.flush()
                stream.fd.sync()
            }
            check(tmp.renameTo(file))
        } finally {
            tmp.delete()
        }
        return ticket(id)
    }

    private fun read(file: File): ExportData {
        val digest = MessageDigest.getInstance("SHA-256")
        return file.inputStream().buffered().use { stream ->
            val source = DigestInputStream(stream, digest)
            val input = DataInputStream(source)
            check(input.readInt() == EXPORT_MAGIC && input.readUTF() == file.nameWithoutExtension)
            val name = input.readUTF()
            val mime = input.readUTF()
            val size = input.readInt()
            check(size in 0..MAX_EXPORT)
            val bytes = ByteArray(size)
            input.readFully(bytes)
            source.on(false)
            val expected = ByteArray(32)
            input.readFully(expected)
            check(input.read() == -1 && MessageDigest.isEqual(digest.digest(), expected))
            ExportData(name, mime, bytes)
        }
    }

    fun ticket(id: String): ExportTicket {
        val data = read(requireFile(id))
        return ExportTicket(id, data.name, data.mime, data.bytes.size)
    }

    fun inspect(): JSONObject? {
        val id = pending()?.nameWithoutExtension ?: return null
        return try {
            ticket(id).projection()
        } catch (_: Exception) {
            // 元数据损坏时不猜测文件类型，保留由用户明确丢弃的入口。
            ExportTicket(id, "无法读取的导出文件", "application/octet-stream", 0)
                .projection().put("unreadable", true)
        }
    }

    fun discard(id: String) {
        if (!requireFile(id).delete()) throw ExportError("无法清理本机导出暂存")
    }

    fun write(id: String, writeToSelection: (ByteArray) -> Unit) {
        // 在打开外部目标（可能立即截断文件）前确认暂存仍属这次操作，且内容完整。
        val data = read(requireFile(id))
        writeToSelection(data.bytes)
        discard(id)
    }
}
