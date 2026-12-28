package me.colanns.mahoshojo.mobile

import android.content.Intent
import org.json.JSONObject

/**
 * 试验包各自独立的深链。只允许打开少数无副作用页面，原始 URI、参数和 extras 不进 WebView。
 * 这些可被第三方声明的 scheme 不承载登录、凭据、导入或执行授权。
 */
class MobileLinks(private val scheme: String) {
    private var pending: String? = null

    fun receive(intent: Intent): Boolean {
        if (intent.action != Intent.ACTION_VIEW) return false
        val uri = intent.data ?: return false
        val path = uri.encodedPath ?: return false
        if (path !in setOf("/local-library", "/encyclopedia", "/rpg", "/name")) return false
        if (uri.toString() != "$scheme://open$path") return false
        pending = path
        return true
    }

    fun take(): JSONObject {
        val path = pending
        pending = null
        return JSONObject().put("path", path ?: JSONObject.NULL)
    }
}

// 保留 launcher 的组件与分类，避免破坏系统任务匹配。宿主 SDK 不接收外部 URI、ClipData 和 extras。
fun launcherIntent(original: Intent): Intent =
    if (original.action == Intent.ACTION_MAIN && original.data == null) original.cloneFilter()
    else Intent(Intent.ACTION_MAIN).setComponent(original.component)
