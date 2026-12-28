package me.colanns.mahoshojo.mobile

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import kotlin.math.roundToInt

// 系统回收并不一定是内存不足，只有系统退出记录才能确认具体原因。
internal fun recoveryMessage(didCrash: Boolean): String {
    val reason = if (didCrash) {
        "页面意外退出。若反复出现，请更新系统 WebView，并保留应用数据。"
    } else {
        "系统回收了页面，可能是可用内存不足。"
    }
    return reason + "未保存的输入可能已丢失。\n\n" +
        "导入中断时，请先核对已保存的内容，再重新选择文件。导出中断时，请检查目标文件和首页的暂存提示。\n\n" +
        "已发送的请求可能仍在进行，应用不会自动重发。重新打开后，可在「随笔」查看最近一次生成或停止请求。"
}

/** 一份绑定只属于一个 Activity。渲染进程中断后，不复用旧页面，也不自动重复导航或生成。 */
class MobileScreen(private val activity: AppCompatActivity, scheme: String) {
    val files = MobileFiles(activity)
    val links = MobileLinks(scheme)
    internal var view: WebView? = null
        private set
    @Volatile
    var interrupted = false
        private set

    fun receive(intent: Intent) {
        if (!interrupted && links.receive(intent)) {
            view?.evaluateJavascript("window.dispatchEvent(new Event('mobilelink'))", null)
        }
    }

    fun bind(webView: WebView) {
        view = webView
        bindMobileView(activity, webView)
    }

    fun unbind() {
        interrupted = true
        view = null
    }

    fun rendererGone(lost: WebView, didCrash: Boolean): Boolean {
        val current = view === lost
        if (current) unbind()
        (lost.parent as? ViewGroup)?.removeView(lost)
        lost.destroy()
        if (current && !activity.isDestroyed && !activity.isFinishing && !activity.isChangingConfigurations) {
            showRecovery(didCrash)
        }
        return true
    }

    // WebView 已失效，只使用 Android 控件。由用户决定何时重建，避免重复加载同一页造成启动循环。
    private fun showRecovery(didCrash: Boolean) {
        val night = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val dark = night == Configuration.UI_MODE_NIGHT_YES
        applyBars(activity, dark)
        val ink = if (dark) Color.WHITE else Color.rgb(15, 23, 42)
        val spacing = (activity.resources.displayMetrics.density * 24).roundToInt()
        val content = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(spacing, spacing, spacing, spacing)
            addView(TextView(context).apply {
                text = "页面已中断"
                textSize = 22f
                setTextColor(ink)
                setTypeface(typeface, Typeface.BOLD)
                isAccessibilityHeading = true
            })
            addView(TextView(context).apply {
                text = recoveryMessage(didCrash)
                setPadding(0, spacing, 0, spacing)
                textSize = 16f
                setTextColor(ink)
            })
            addView(Button(context).apply {
                text = "重新打开首页"
                setOnClickListener {
                    isEnabled = false
                    activity.recreate()
                }
            })
        }
        activity.setContentView(ScrollView(activity).apply {
            isFillViewport = true
            addView(content)
        })
    }
}
