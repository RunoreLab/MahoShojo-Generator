package me.colanns.mahoshojo.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.nio.ByteBuffer
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class VaultError internal constructor() : Exception("无法访问本机安全凭据，请检查设备存储或重新配置连接。")

/**
 * 一个 App 安装实例共用一把不可导出的 Keystore 密钥。
 * 密文不参与系统备份，引用作为附加认证数据，复制或替换文件不能跨连接复用凭据。
 * 仅供原生执行器使用，禁止将 read 映射到 WebView。
 */
internal class Vault(context: Context) {
    private val app = context.applicationContext

    private companion object {
        val lock = Any()
        val validRef = Regex("[A-Za-z0-9_.:-]{1,256}")
        const val KEY_ALIAS = "mahoshojo.mobile.provider.v1"
        const val PROVIDER = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BYTES = 16
        const val MAX_BYTES = 8192
    }

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance(PROVIDER).apply { load(null) }
        val existing = store.getKey(KEY_ALIAS, null)
        if (existing is SecretKey) return existing
        if (!create || store.containsAlias(KEY_ALIAS)) throw VaultError()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).run {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
            generateKey()
        }
    }

    // AtomicFile 自身不提供互斥，进程中所有 Vault 实例在同一把锁内访问。
    private fun <T> access(ref: String, action: (AtomicFile, ByteArray) -> T): T = synchronized(lock) {
        if (!validRef.matches(ref)) throw VaultError()
        try {
            val aad = ref.toByteArray(Charsets.UTF_8)
            val digest = MessageDigest.getInstance("SHA-256").digest(aad)
            val name = digest.joinToString("") { "%02x".format(it) }
            val directory = File(app.noBackupFilesDir, "mobile-vault-v1")
            if (!directory.isDirectory && !directory.mkdirs()) throw VaultError()
            action(AtomicFile(File(directory, name)), aad)
        } catch (_: Exception) {
            throw VaultError()
        }
    }

    private fun decrypt(file: AtomicFile, aad: ByteArray): ByteArray? {
        val input = try {
            file.openRead()
        } catch (e: FileNotFoundException) {
            if (file.baseFile.exists()) throw e
            return null
        }
        val bytes = input.use {
            val size = it.channel.size()
            if (size !in (IV_BYTES + TAG_BYTES + 1L)..(IV_BYTES + TAG_BYTES + MAX_BYTES).toLong()) throw VaultError()
            val buffer = ByteArray(size.toInt())
            java.io.DataInputStream(it).readFully(buffer)
            if (it.read() != -1) throw VaultError()
            buffer
        }
        return Cipher.getInstance(TRANSFORMATION).run {
            init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(TAG_BYTES * 8, bytes, 0, IV_BYTES))
            updateAAD(aad)
            doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
        }
    }

    fun set(ref: String, value: String) = access(ref) { file, aad ->
        if (value.length !in 1..MAX_BYTES || value.isBlank() || !Charsets.UTF_8.newEncoder().canEncode(value)) {
            throw VaultError()
        }
        val plain = value.toByteArray(Charsets.UTF_8)
        try {
            if (plain.size > MAX_BYTES) throw VaultError()
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key(true))
            cipher.updateAAD(aad)
            val iv = cipher.iv
            if (iv.size != IV_BYTES) throw VaultError()
            val encrypted = cipher.doFinal(plain)
            val stream = file.startWrite()
            try {
                stream.write(iv)
                stream.write(encrypted)
                stream.fd.sync()
                file.finishWrite(stream)
            } catch (error: IOException) {
                file.failWrite(stream)
                throw error
            }
            // 低空间或替换失败时，部分 Android 版本仅记录错误；回读成功才确认。
            val verified = decrypt(file, aad) ?: throw VaultError()
            try {
                if (!MessageDigest.isEqual(plain, verified)) throw VaultError()
            } finally {
                verified.fill(0)
            }
        } finally {
            plain.fill(0)
        }
    }

    fun has(ref: String) = access(ref) { file, aad ->
        val bytes = decrypt(file, aad)
        bytes?.fill(0)
        bytes != null
    }

    fun delete(ref: String) = access(ref) { file, _ ->
        file.delete()
        if (file.baseFile.exists()) throw VaultError()
    }

    internal fun read(ref: String): String? = access(ref) { file, aad ->
        val bytes = decrypt(file, aad) ?: return@access null
        try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
        } finally {
            bytes.fill(0)
        }
    }
}
