package me.colanns.mahoshojo.mobile

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.util.TypedValue
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt
import org.json.JSONObject

interface MobileOwner {
    val screen: MobileScreen
}

// 系统栏下的留白与 UI 的 --app-surface 同色。只收亮暗枚举，不向页面开放窗口控制。
@Suppress("DEPRECATION")
internal fun applyBars(activity: Activity, dark: Boolean) {
    val window = activity.window
    val root = activity.findViewById<android.view.View>(android.R.id.content)
    val color = if (dark) Color.rgb(15, 23, 42) else Color.WHITE
    root.setBackgroundColor(color)
    // API 29+ 的三键导航会在应用底色上再叠一层旧主题遮罩。图标和实色留白已由此处配对控制。
    window.isNavigationBarContrastEnforced = false
    if (Build.VERSION.SDK_INT < 35) {
        window.statusBarColor = color
        window.navigationBarColor = color
    }
    WindowCompat.getInsetsController(window, root).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
    }
}

internal fun bindMobileView(activity: AppCompatActivity, webView: WebView) {
    val screen = (activity as MobileOwner).screen
    WebViewCompatibility.warnIfNeeded(activity)
    WindowCompat.setDecorFitsSystemWindows(activity.window, false)
    val mode = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    applyBars(activity, mode == Configuration.UI_MODE_NIGHT_YES)
    webView.settings.apply {
        allowFileAccess = false
        javaScriptCanOpenWindowsAutomatically = false
        setGeolocationEnabled(false)
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        setSupportMultipleWindows(false)
    }
    // 避免调整字号时销毁输入中的页面。WebView 的缩放只有一个百分比，
    // 以 16sp 正文为基准，使用系统的 sp 转换以兼容非线性字体缩放。
    fun updateTextZoom(view: WebView) {
        val metrics = activity.resources.displayMetrics
        val size = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 16f, metrics)
        val zoom = (100f * size / (16f * metrics.density)).roundToInt()
        if (view.settings.textZoom != zoom) view.settings.textZoom = zoom
    }
    updateTextZoom(webView)
    activity.addOnConfigurationChangedListener {
        screen.view?.post {
            if (!activity.isDestroyed && !activity.isFinishing) screen.view?.let(::updateTextZoom)
        }
    }
    val root = activity.findViewById<android.view.View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
        val edges = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
            WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
        view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
        WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(root)
    activity.onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            val current = screen.view
            if (current == null) {
                activity.moveTaskToBack(true)
                return
            }
            current.evaluateJavascript(
                "window.dispatchEvent(new Event('mobileback', {cancelable:true}))"
            ) { unhandled -> if (unhandled != "false" && screen.view === current) activity.moveTaskToBack(true) }
        }
    })
}

// 应用进程内共用一份实例。页面重建不会重启生成或更换连接。
private class Services(context: Context) {
    val local = LocalStore(context)
    val cards = Cards(context)
    val direct = Direct(context)
}

internal fun failure(reason: String) = JSONObject().put("ok", false).put("error", reason)
internal fun success(data: JSONObject) = JSONObject().put("ok", true).put("data", data)

object MobileHost {
    private val worker = ThreadPoolExecutor(2, 2, 30, TimeUnit.SECONDS, ArrayBlockingQueue(12))
    private var shared: Services? = null

    @Synchronized
    private fun services(context: Context) =
        shared ?: Services(context.applicationContext).also { shared = it }

    fun execute(activity: Activity, request: JSONObject, reply: (JSONObject) -> Unit) {
        val screen = (activity as? MobileOwner)?.screen
        if (screen == null || screen.interrupted) return reply(failure("页面已关闭"))
        val op = request.opt("operation") as? String
        val payload = request.optJSONObject("payload")
        if (payload == null || op == null || request.length() != 2) {
            reply(failure("无效的移动端请求"))
            return
        }
        if (op == "barTheme") {
            val dark = payload.opt("dark")
            if (dark !is Boolean || payload.length() != 1) return reply(failure("无效的外观设置"))
            activity.runOnUiThread {
                if (!activity.isDestroyed && !activity.isFinishing && !screen.interrupted) applyBars(activity, dark)
                reply(success(JSONObject()))
            }
            return
        }
        if (op == "homeReady" && payload.length() == 0) {
            activity.runOnUiThread {
                if (!activity.isDestroyed && !activity.isFinishing && !screen.interrupted) activity.reportFullyDrawn()
                reply(success(JSONObject()))
            }
            return
        }
        if (op == "takeLink") {
            activity.runOnUiThread {
                if (screen.interrupted || payload.length() != 0) reply(failure("无效的页面请求"))
                else reply(success(screen.links.take()))
            }
            return
        }
        if (op == "exportFile" || op == "shareFile" || op == "pendingExport" ||
            op == "retryExport" || op == "discardExport") {
            activity.runOnUiThread { screen.files.begin(op, payload, reply) }
            return
        }
        try {
            worker.execute task@{
                if (screen.interrupted) return@task reply(failure("页面已关闭"))
                val result = try {
                    val host = services(activity)
                    success(when (op) {
                        "rpgRead", "rpgWrite" -> host.local.call(op, payload)
                        "cardList", "cardGet", "cardPut", "cardInsert", "cardDelete",
                        "cardRestore", "cardPurge" -> host.cards.call(op, payload)
                        "directProfile", "directSave", "directDelete", "directStart", "directPoll",
                        "directCurrent", "directCancel", "directPending", "directAcknowledge",
                        "writingInspect", "writingRead", "writingDiscard" ->
                            host.direct.call(op, payload)
                        else -> throw IllegalArgumentException()
                    })
                } catch (e: LocalStoreError) {
                    failure(e.code)
                } catch (e: CardsError) {
                    failure(e.message ?: "本地卡操作失败")
                } catch (e: DirectError) {
                    failure(e.message ?: "直连操作失败")
                } catch (_: VaultError) {
                    failure("无法使用设备安全凭据，请解锁后重试")
                } catch (_: Exception) {
                    failure("操作未完成，请检查数据和设备可用空间")
                }
                reply(result)
            }
        } catch (_: RejectedExecutionException) {
            reply(failure("设备繁忙，请稍后重试"))
        }
    }
}
