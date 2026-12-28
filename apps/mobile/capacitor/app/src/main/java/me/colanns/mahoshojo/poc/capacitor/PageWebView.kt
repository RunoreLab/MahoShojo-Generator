package me.colanns.mahoshojo.poc.capacitor

import android.content.Context
import android.util.AttributeSet
import android.webkit.ValueCallback
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.CapacitorWebView

/** 每个 Activity 独占一个页面。以下操作与 WebView 的销毁均在主线程执行。 */
class PageWebView(context: Context, attrs: AttributeSet) : CapacitorWebView(context, attrs) {
    private var retired = false

    internal fun retire() {
        if (retired) return
        retired = true
        // Capacitor 8 的 MessageHandler 优先注册监听器，不支持时回退到同名接口。
        // 在 Bridge 关闭插件线程前停止接收消息，避免旧页的轮询再派发给已退出的线程。
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(this, "androidBridge")
        }
        removeJavascriptInterface("androidBridge")
    }

    override fun evaluateJavascript(script: String, resultCallback: ValueCallback<String>?) {
        // Capacitor 的 Cordova 兼容层会将 pause 等事件排入主队列，可能晚于页面销毁。
        if (!retired) super.evaluateJavascript(script, resultCallback)
    }

    override fun destroy() {
        // 渲染进程已经退出时直接销毁，不再操作消息接口。
        retired = true
        super.destroy()
    }
}
