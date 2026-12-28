package me.colanns.mahoshojo.poc.capacitor

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.*
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayInputStream
import me.colanns.mahoshojo.mobile.*

class MainActivity : BridgeActivity(), MobileOwner {
    override val screen = MobileScreen(this, "maho-capacitor-test")

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(Intent(Intent.ACTION_MAIN))
        screen.receive(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        if (savedInstanceState == null) screen.receive(intent)
        setIntent(launcherIntent(intent))
        registerPlugin(BundledAssetsOnly::class.java)
        registerPlugin(MahoPlugin::class.java)
        super.onCreate(savedInstanceState)
        val host = bridge ?: return // 系统缺少 WebView 时保留框架的错误说明
        host.webViewClient = LocalClient(host, ::rendererGone)
        screen.bind(host.webView)
    }

    override fun onDestroy() {
        screen.unbind()
        (bridge?.webView as? PageWebView)?.retire()
        super.onDestroy()
    }

    private fun rendererGone(view: WebView, didCrash: Boolean): Boolean {
        // BridgeActivity 暂停时会向页面发送 pause 事件。先解除旧桥并结束插件生命周期，
        // 避免重建 Activity 时再次调用已经销毁的 WebView。
        val old = bridge
        if (old != null && old.webView === view) {
            bridge = null
            old.onDestroy()
        }
        return screen.rendererGone(view, didCrash)
    }
}

// Capacitor 8 的 WebView 插件可以切换或持久化资源根目录，且没有 disabled 选项。
// 在 Bridge 创建页面以前用同 ID 的无操作插件替换。升级时由设备测试核对实际插件表。
@CapacitorPlugin(name = "WebView")
class BundledAssetsOnly : Plugin()

internal fun allowedAsset(url: Uri): Boolean {
    if (url.scheme != "https" || url.encodedAuthority != "localhost") return false
    val path = url.path ?: return false
    if (!path.startsWith("/") || path.startsWith("/_capacitor_")) return false
    return !path.contains('\\') && path.split('/').none { it == "." || it == ".." }
}

// 禁用 Capacitor 自带文件、content URI、HTTP 代理路由。对外连接只由受约束的 Direct 执行。
private class LocalClient(host: Bridge, private val onGone: (WebView, Boolean) -> Boolean) : BridgeWebViewClient(host) {
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail) = onGone(view, detail.didCrash())

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (request.method == "GET" && allowedAsset(request.url)) return super.shouldInterceptRequest(view, request)
        return WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))
    }
}

@CapacitorPlugin(name = "Maho")
class MahoPlugin : Plugin() {
    override fun shouldOverrideLoad(url: Uri): Boolean? =
        if (allowedAsset(url) && url.path in listOf("/", "/index.html")) null else true

    @PluginMethod
    fun execute(call: PluginCall) {
        val owner = activity as MainActivity
        MobileHost.execute(owner, call.data) { result ->
            val response = JSObject(result.toString())
            owner.runOnUiThread {
                if (!owner.screen.interrupted && !owner.isDestroyed && !owner.isFinishing) {
                    call.resolve(response)
                }
            }
        }
    }
}
