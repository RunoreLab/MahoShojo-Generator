package me.colanns.mahoshojo.mobile

import android.app.AlertDialog
import android.app.Dialog
import android.os.Bundle
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.fragment.app.DialogFragment

// 当前样式以 Tailwind CSS 4 的 Chromium 111 为参考。厂商定制的版本号未必对应内核版本。
// 仅提醒，不按 Android 版本或包版本拒绝启动。
internal fun oldSystemWebView(provider: String, version: String?): Boolean {
    if (provider != "com.android.webview" && provider != "com.google.android.webview") return false
    val major = version?.substringBefore('.')?.toIntOrNull() ?: return false
    return major in 1 until 111
}

// 旧组件可能连静态提示都无法正确绘制，使用 Android 本身的对话框。
class WebViewCompatibility : DialogFragment() {
    override fun onCreateDialog(savedInstanceState: Bundle?): Dialog =
        AlertDialog.Builder(requireContext())
            .setTitle("请更新系统 WebView")
            .setMessage("当前系统 WebView 较旧，可能无法显示页面。请通过系统更新或设备的应用商店更新 Android System WebView，然后重新打开应用。\n\n请保留应用数据。清除数据或卸载会丢失本机作品。")
            .setPositiveButton("退出应用") { _, _ -> activity?.finish() }
            .setNegativeButton("继续尝试", null)
            .create()

    companion object {
        private const val TAG = "maho-webview-compatibility"

        fun warnIfNeeded(activity: AppCompatActivity) {
            val provider = WebView.getCurrentWebViewPackage() ?: return
            if (!oldSystemWebView(provider.packageName, provider.versionName)) return
            val manager = activity.supportFragmentManager
            if (!manager.isStateSaved && !manager.isDestroyed && manager.findFragmentByTag(TAG) == null) {
                WebViewCompatibility().show(manager, TAG)
            }
        }
    }
}
