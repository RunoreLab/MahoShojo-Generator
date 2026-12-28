package me.colanns.mahoshojo.mobile

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.webkit.WebView
import androidx.core.view.WindowCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 仅运行于全新安装的专用模拟器验证包。会通过真实页面写入一份预设初战存档和临时直连配置。
 * 不清库，不接管已有安装。重跑前应由测试环境重新提供干净的 PoC 包。
 */
@RunWith(AndroidJUnit4::class)
class HostWorkflowTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val origin = "https://localhost"
    private val scheme = "maho-capacitor-test"
    private lateinit var scenario: ActivityScenario<Activity>
    private val retryText = "再次生成成功🌷" + "月光越过石桥。".repeat(1500) + "最后一段🌙"

    // 失败诊断只关联本次跨页面测试。不要在阶段标识中加入正文、连接或文件信息。
    private val attempt = InstrumentationRegistry.getArguments().getString("mahoAttempt")
        ?.takeIf { it.matches(Regex("[a-f0-9-]{36}")) }

    private fun phase(name: String) {
        if (attempt != null) Log.i("MahoHostTest", "attempt=$attempt phase=$name")
    }

    private fun requireCleanEmulator() {
        assertTrue("仅限 Android 模拟器验证包", context.packageName == "me.colanns.mahoshojo.poc.capacitor")
        assertTrue("仅限专用模拟器", Build.HARDWARE in setOf("ranchu", "goldfish", "cutf_cvm"))
        for (name in listOf("mobile-direct.db", "mobile-cards.db", "mobile-rpg.db")) {
            assertFalse("已有业务数据库，未进入应用。请使用新安装的专用模拟器验证包。", context.getDatabasePath(name).exists())
        }
    }

    private fun findWebView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) {
            for (index in 0 until view.childCount) findWebView(view.getChildAt(index))?.let { return it }
        }
        return null
    }

    private fun waitUntil(label: String, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 15_000
        do {
            if (condition()) return
            SystemClock.sleep(80)
        } while (SystemClock.elapsedRealtime() < deadline)
        throw AssertionError("等待超时：$label")
    }

    // 只返回状态码。失败时不会把页面正文、输入、生成内容、JS 源码或 URI 写进断言消息。
    private fun expectPage(label: String, predicate: String) = waitUntil(label) {
        val answer = ArrayBlockingQueue<String>(1)
        scenario.onActivity { activity ->
            val web = findWebView(activity.window.decorView)
            val url = web?.url
            if (web == null || url.isNullOrEmpty() || url == "about:blank") {
                answer.offer("0")
                return@onActivity
            }
            if (url !in setOf(origin, "$origin/", "$origin/index.html")) {
                answer.offer("-1")
                return@onActivity
            }
            web.evaluateJavascript("""
                (() => {
                  // getUrl() 可能已指向首个导航，但 evaluateJavascript 仍运行在初始空白文档。
                  if (location.href === 'about:blank') return 0;
                  if (location.origin !== '$origin' || !window.isSecureContext || self !== top) return -1;
                  if (!document.body || document.readyState === 'loading') return 0;
                  const text = document.body.innerText;
                  if (text.includes('页面未能正常打开') || text.includes('此功能尚未接入')) return -2;
                  const el = selector => document.querySelector(selector);
                  const all = selector => Array.from(document.querySelectorAll(selector));
                  const button = name => all('button').find(b => b.textContent.trim() === name);
                  const click = b => {
                    if (!b || b.disabled || !b.getClientRects().length) return false;
                    b.scrollIntoView({block: 'center'});
                    b.click();
                    return true;
                  };
                  return ($predicate) ? 1 : 0;
                })()
            """.trimIndent()) { answer.offer(it ?: "null") }
        }
        // 首次初始化 WebView 在干净模拟器、低 I/O 带宽时可能跨越几秒。只等当前回调，不能重复点击。
        when (answer.poll(15, TimeUnit.SECONDS)) {
            "1" -> true
            "0" -> false
            "-1" -> throw AssertionError("非预期 WebView 来源：$label")
            "-2" -> throw AssertionError("页面加载失败或入口未接入：$label")
            null -> throw AssertionError("WebView 未响应：$label")
            else -> throw AssertionError("页面断言脚本未正常执行：$label")
        }
    }

    private fun home() = expectPage("可信首页",
        "document.title === '魔法少女生成器' && all('nav[aria-label=功能] button').length >= 12")

    private fun open(title: String, ready: String) {
        expectPage("点击 $title", "click(all('nav[aria-label=功能] button').find(b => b.textContent.trim().startsWith('$title')))")
        expectPage("加载 $title", "document.title === '$title' && el('header button[aria-label=首页]') && ($ready)")
    }

    private fun backHome() {
        instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        home()
    }

    private fun deepLink(path: String) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("$scheme://open$path"))
            .addCategory(Intent.CATEGORY_BROWSABLE).setPackage(context.packageName)
        val target = context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
        assertEquals("深链未解析到本包", context.packageName, target?.activityInfo?.packageName)
        scenario.onActivity { it.startActivity(intent) }
    }

    // 只记录布尔值，不持有 URL、正文或密钥。真实回环请求在原生端另行校验目标和内容。
    private fun watchLocalJourney() = expectPage("开始检查本地流程的 WebView 外联", """
        (() => {
          const external = input => {
            try {
              const url = new URL(input, location.href);
              return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) &&
                url.origin !== location.origin;
            } catch { return false; }
          };
          let attempted = false;
          const inspect = entries => { if (entries.some(item => external(item.name))) attempted = true; };
          const watcher = new PerformanceObserver(list => inspect(list.getEntries()));
          const violation = event => { if (external(event.blockedURI)) attempted = true; };
          watcher.observe({type: 'resource', buffered: true});
          document.addEventListener('securitypolicyviolation', violation);
          window.finishMahoJourneyCheck = () => {
            inspect(watcher.takeRecords());
            watcher.disconnect();
            document.removeEventListener('securitypolicyviolation', violation);
            return !attempted;
          };
          return true;
        })()
    """.trimIndent())

    private fun openSavedReport() {
        // 系统选择器另作设备验收。这里模拟已选定文件的 change，检查 React 实际渲染后的落点。
        expectPage("打开本地战报文件", """
            (() => {
              const input = el('input[type=file][accept*=".txt"]');
              if (!input || input.disabled) return false;
              const files = new DataTransfer();
              files.items.add(new File(['旧桥上的灯。'.repeat(320)], '灯.txt', {type: 'text/plain'}));
              input.files = files.files;
              input.dispatchEvent(new Event('change', {bubbles: true}));
              return true;
            })()
        """.trimIndent())
        expectPage("手动打开战报后阅读区出现在顶栏下方", """
            (() => {
              const reader = el('article[aria-label=战报阅读]');
              const header = el('header button[aria-label=返回]')?.closest('header');
              if (!reader?.textContent.includes('旧桥上的灯') || !header || button('导出正文 TXT')?.disabled) return false;
              const top = reader.getBoundingClientRect().top;
              const gap = top - header.getBoundingClientRect().bottom;
              return gap >= -1 && gap <= 48 && top < innerHeight;
            })()
        """.trimIndent())
    }

    private fun visitPages() {
        phase("home")
        home()
        phase("recreate")
        // 不依赖设备当前的旋转或字体设置，强制经历同一进程内 Activity 销毁与重建。
        // 后续整条流程必须经新界面访问原生能力，包括 SQLite、文件和直连确认。
        lateinit var previous: Activity
        scenario.onActivity { previous = it }
        scenario.recreate()
        scenario.onActivity { assertTrue("模拟器没有实际重建界面", it !== previous && previous.isDestroyed) }
        home()
        watchLocalJourney()
        phase("storage")
        open("本地卡库", "el('[data-testid=page-local-library] [data-testid=local-cards-empty]') && text.includes('本地库中还没有数据卡')")
        assertTrue("本地卡库未打开原生存储", context.getDatabasePath("mobile-cards.db").isFile)
        backHome()
        open("角色历练", "text.includes('选一位角色，开始第一场战斗') && button('管理存档')")
        expectPage("以预设开始初战", "click(all('button').find(b => b.textContent.trim().endsWith('开始初战')))")
        val inBattle = "el('section[aria-label=手牌]') && document.body.textContent.includes('本机自动保存')"
        expectPage("初战完成本机保存", inBattle)
        assertTrue("角色历练未打开原生存储", context.getDatabasePath("mobile-rpg.db").isFile)
        backHome()
        open("角色历练", inBattle)
        backHome()
        phase("routes")
        for ((title, ready) in listOf(
            "花名灵感" to "button('换一批') && button('导出本批花名')",
            "自由生成" to "text.includes('模型直连') && button('生成数据卡')",
            "角色组队" to "el('textarea[aria-label=\"粘贴队员 JSON\"]') && button('另存队员源 JSON')",
            "普通战斗" to "text.includes('魔法少女竞技场') && text.includes('打开本地战报') && button('生成普通战报')",
            "随笔" to "el('textarea') && button('开始生成')",
            "问卷编辑" to "text.includes('编辑本地问卷') && el('input[type=file]')",
            "酒馆转换" to "text.includes('酒馆生态') && text.includes('在本地转换 SillyTavern')",
            "卡牌工坊" to "button('导出工坊存档 JSON') && el('section[aria-label=预览和导出]')",
            "离线百科" to "text.includes('篇离线条目') && el('a[href^=\"#/encyclopedia/\"]')"
        )) {
            open(title, ready)
            if (title == "普通战斗") openSavedReport()
            backHome()
        }
        deepLink("/rpg?unexpected=1")
        deepLink("/name")
        expectPage("运行中接收深链", "document.title === '花名灵感' && button('换一批')")
        backHome() // 如果非法参数的 /rpg 也被消费，返回将落在战斗页面。
        open("设置", "el('#connection') && el('form input[type=password]') && text.includes('Android · Capacitor')")
        expectPage("初始连接为空", "!button('删除连接') && !el('form input[type=url]').value")
        for ((title, mode) in listOf("深色" to "dark", "浅色" to "light")) {
            expectPage("切换$title", "click(button('$title'))")
            expectPage("页面$title 生效", "document.documentElement.dataset.colorMode === '$mode'")
            waitUntil("系统栏跟随$title") {
                var applied = false
                scenario.onActivity { activity ->
                    val bars = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                    applied = bars.isAppearanceLightStatusBars == (mode == "light") &&
                        bars.isAppearanceLightNavigationBars == (mode == "light")
                }
                applied
            }
        }
        expectPage("恢复跟随系统", "click(button('跟随系统'))")
    }

    private fun fill(label: String, selector: String, value: String) {
        expectPage("填写 $label", """
            (() => {
              const field = $selector;
              if (!field || field.disabled) return false;
              const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set;
              setter.call(field, ${JSONObject.quote(value)});
              field.dispatchEvent(new Event('input', {bubbles:true}));
              return true;
            })()
        """.trimIndent())
    }

    // 让 evaluateJavascript 先回调，再由系统对话框接管。禁止替换 confirm 或绕开接收方确认。
    private fun confirm(action: String, selector: String, vararg expected: String) {
        expectPage(action, """
            (() => {
              const b = $selector;
              if (!b || b.disabled) return false;
              setTimeout(() => b.click(), 100);
              return true;
            })()
        """.trimIndent())
        acceptConfirmation(action, *expected)
    }

    private fun acceptConfirmation(action: String, vararg expected: String) {
        waitUntil("$action 的系统确认框") {
            val root = instrumentation.uiAutomation.rootInActiveWindow ?: return@waitUntil false
            if (root.packageName?.toString() != context.packageName ||
                expected.any { root.findAccessibilityNodeInfosByText(it).isEmpty() }) return@waitUntil false
            val ok = root.findAccessibilityNodeInfosByViewId("android:id/button1").singleOrNull()
            ok != null && ok.isVisibleToUser && ok.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        }
    }

    private fun readRequest(socket: Socket, key: String, marker: String? = null): DataInputStream {
        socket.soTimeout = 8_000
        val input = DataInputStream(socket.getInputStream())
        val header = StringBuilder()
        while (!header.endsWith("\r\n\r\n")) {
            assertTrue("回环请求头过长", header.length < 16_384)
            header.append(input.readUnsignedByte().toChar())
        }
        val lines = header.toString().split("\r\n")
        assertTrue("回环接口路径错误", lines.first() == "POST /host/v1/chat/completions HTTP/1.1")
        val headers = lines.drop(1).filter { ':' in it }
            .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
        assertTrue("未收到测试用凭据", headers["authorization"] == "Bearer $key")
        val length = headers["content-length"]?.toIntOrNull() ?: 0
        assertTrue("回环请求正文长度异常", length in 1..(if (marker == null) 4096 else 1024 * 1024))
        val bytes = ByteArray(length)
        input.readFully(bytes)
        val request = JSONObject(bytes.toString(Charsets.UTF_8))
        assertEquals("host-sse", request.getString("model"))
        assertTrue(request.getBoolean("stream"))
        val messages = request.getJSONArray("messages")
        assertFalse("密钥不应进入消息正文", messages.toString().contains(key))
        if (marker == null) {
            assertEquals(1, messages.length())
            assertEquals("灯下的猫", messages.getJSONObject(0).getString("content"))
        } else {
            assertTrue("请求中没有本次选择的合成材料", messages.toString().contains(marker))
            assertEquals("user", messages.getJSONObject(messages.length() - 1).getString("role"))
        }
        return input
    }

    private fun sendComplete(socket: Socket, content: String) {
        val sse = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n" +
            "data: {\"choices\":[{\"delta\":{\"content\":" + JSONObject.quote(content) + "}}]}\n\ndata: [DONE]\n\n"
        socket.getOutputStream().apply { write(sse.toByteArray()); flush() }
    }

    private fun replyWithPartialText(socket: Socket, key: String, beforeStop: () -> Unit = {}) {
        val input = readRequest(socket, key)
        expectPage("在首段前等待回复", "text.includes('等待模型回复') && !text.includes('正在接收正文')")
        // 不发结束帧，只有用户点击停止后才应关闭这个连接。
        val sse = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nConnection: close\r\n\r\n" +
            "data: {\"choices\":[{\"delta\":{\"content\":\"回环片段🌙\"}}]}\r\n\r\n"
        socket.getOutputStream().apply { write(sse.toByteArray()); flush() }
        expectPage("首段后切换到接收状态", """
            text.includes('回环片段🌙') && button('停止生成') &&
            text.includes('正在接收正文') && !text.includes('等待模型回复')
        """.trimIndent())
        beforeStop()
        expectPage("点击停止", "click(button('停止生成'))")
        expectPage("取消保留片段", "text.includes('已停止') && text.includes('回环片段🌙') && button('重新生成')")
        try {
            assertEquals("用户停止后仍有上游数据", -1, input.read())
        } catch (_: SocketException) {
            // 对端复位同样表示连接已关闭。读取超时仍会导致测试失败。
        }
    }

    private fun ensureNoReplay(server: ServerSocket) {
        server.soTimeout = 450
        try {
            server.accept().close()
            throw AssertionError("没有确认发送却重复请求了回环端点")
        } catch (_: SocketTimeoutException) {
            // 仅在显式确认后才能出现新连接。
        }
    }

    private fun retry(server: ServerSocket, base: String, key: String) {
        confirm("保留所需片段后重新生成", "button('重新生成')", "继续会替换当前正文")
        ensureNoReplay(server)
        acceptConfirmation("再次确认接收方和费用", base, "host-sse", "HTTP 明文")
        server.soTimeout = 10_000
        server.accept().use { socket ->
            readRequest(socket, key)
            expectPage("重新生成等待首段时仍标明旧正文", """
                text.includes('回环片段🌙') && text.includes('等待模型回复') &&
                text.includes('下方暂时显示上次正文') && !text.includes('正在接收正文')
            """.trimIndent())
            sendComplete(socket, retryText)
        }
        expectPage("新正文只包含重试结果",
            "text.includes('生成完成') && text.includes('再次生成成功🌷') && !text.includes('回环片段🌙') && !text.includes('上次正文')")
        expectPage("长文分页不提前渲染末段", "!text.includes('最后一段🌙') && click(button('前往末页'))")
        expectPage("末页可以回到开头", "text.includes('最后一段🌙') && !text.includes('再次生成成功🌷') && click(button('回到第一页'))")
        expectPage("回到正文开头", "text.includes('再次生成成功🌷') && !text.includes('最后一段🌙')")
        ensureNoReplay(server)
    }

    // 只打开系统选择器并返回。不选择接收方，不写入共享存储。
    private fun dismissSystemUi(button: String, packages: Set<String>, focusFilename: Boolean = false) {
        val automation = instrumentation.uiAutomation
        expectPage("打开$button", "click(button('$button'))")
        if (focusFilename) {
            // 第二次取消前主动点进文件名输入框，覆盖系统先收起键盘的路径，不改名也不保存。
            waitUntil("聚焦系统文件名输入框") {
                val root = automation.rootInActiveWindow ?: return@waitUntil false
                if (root.packageName?.toString() !in packages) return@waitUntil false
                val field = root.findAccessibilityNodeInfosByViewId("android:id/title")
                    .singleOrNull { it.isEditable && it.isVisibleToUser && it.isEnabled }
                field != null && field.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
        }
        // 输入法冷启动时，两次固定间隔的返回可能都被它接收。先等选择器取得焦点，
        // 第一次返回后，只在键盘已消失且原窗口仍稳定持有焦点时，才允许再次返回。
        var pickerId = -1
        var stableSince = 0L
        var keyboardVisible = false
        var backs = 0
        waitUntil("系统接管并取消$button 后返回") {
            val root = automation.rootInActiveWindow
            val owner = root?.packageName?.toString()
            if (backs > 0 && owner == context.packageName) return@waitUntil true
            if (backs >= 2) return@waitUntil false
            if (root == null || owner !in packages || !root.isVisibleToUser ||
                (backs > 0 && pickerId != root.windowId)) {
                stableSince = 0L
                return@waitUntil false
            }
            val windows = automation.windows
            val hasKeyboard = windows.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
            if (windows.none { it.id == root.windowId && it.isFocused } || (backs > 0 && hasKeyboard)) {
                stableSince = 0L
                return@waitUntil false
            }
            val now = SystemClock.elapsedRealtime()
            if (pickerId != root.windowId || keyboardVisible != hasKeyboard || stableSince == 0L) {
                pickerId = root.windowId
                keyboardVisible = hasKeyboard
                stableSince = now
            }
            // 冷启动的输入法可能还没有可见窗口，稳定期还要覆盖它延迟处理按键的时间。
            val settleMs = if (backs == 0) 750L else 2_500L
            if (now - stableSince >= settleMs) {
                Log.i("MahoHostTest", "取消$button，返回第 ${backs + 1} 次，输入法可见=$hasKeyboard")
                assertTrue("无法取消$button", automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK))
                stableSince = 0L
                backs++
            }
            false
        }
    }

    private fun exportAndShare() {
        val picker = setOf("com.android.documentsui", "com.google.android.documentsui")
        repeat(2) { attempt ->
            dismissSystemUi("保存正文", picker, focusFilename = attempt == 1)
            expectPage("取消导出可再试", "text.includes('已取消保存') && text.includes('再次生成成功🌷') && !button('保存正文').disabled")
        }
        dismissSystemUi("分享", setOf("android", "com.android.intentresolver", "com.google.android.intentresolver"))
        expectPage("打开系统分享不表示已经保存", "text.includes('已打开系统分享') && !text.includes('正文已保存')")
        val files = context.cacheDir.resolve("exports").walkTopDown().filter { it.isFile }.toList()
        assertEquals("只允许这次主动分享的正文", 1, files.size)
        assertTrue("分页后分享文件必须与全文一致", files.single().readText() == retryText)
    }

    // 同一张卡经过真实的结构化生成、未签名预览、SQLite 保存与选角，最终进入普通战报请求。
    private fun createAndBattle(server: ServerSocket, base: String, key: String) {
        backHome()
        open("自由生成", "el('textarea[aria-label=提示词]') && text.includes('host-sse')")
        fill("自由生成", "el('textarea[aria-label=提示词]')", "一位给旅人指路的灯使")
        confirm("生成合成角色", "button('生成数据卡')", base, "host-sse")
        server.soTimeout = 10_000
        server.accept().use { socket ->
            readRequest(socket, key, "一位给旅人指路的灯使")
            sendComplete(socket, """{"name":"雾桥灯使","content":"她会在雨里点燃一盏青灯。","signature":"fake"}""")
        }
        expectPage("生成卡片无受信签名", "text.includes('雾桥灯使') && text.includes('未签名') && click(button('保存到本地卡库'))")
        expectPage("本机保存完成", "text.includes('已保存到本地卡库') && button('本地库已保存') && click(button('清空提示词'))")
        expectPage("从生成页进入本地库", "!el('textarea[aria-label=提示词]').value && click(button('打开本地库'))")
        expectPage("本地库重新读出合成角色", "el('[data-testid=page-local-library]') && text.includes('雾桥灯使')")
        expectPage("回到主页选择玩法", "click(el('header button[aria-label=首页]'))")
        home()

        open("普通战斗", "text.includes('host-sse') && button('生成普通战报')")
        expectPage("选择内置预设", "click(el('button[aria-label^=选择预设角色]'))")
        expectPage("展开本机角色卡库", "el('button[aria-label^=取消选择预设角色]') && " +
            "click(all('button[aria-expanded=false]').find(b => b.textContent.includes('本机角色卡库')))")
        expectPage("读取本机角色", "click(button('读取本机角色卡'))")
        expectPage("选择生成的角色", "click(all('button').find(b => b.textContent.startsWith('选择 · ') && b.textContent.includes('雾桥灯使')))")
        expectPage("阵容通过检查", "button('生成普通战报')?.disabled === false")
        confirm("发起普通战斗", "button('生成普通战报')", base, "host-sse")
        server.accept().use { socket ->
            readRequest(socket, key, "她会在雨里点燃一盏青灯")
            sendComplete(socket, "# 桥上的灯\n\n雨停之前，她找到了同伴。[链接](https://example.invalid/)\n\n![图片](https://example.invalid/a.png)")
        }
        expectPage("战报可读，模型链接与外部图片无导航能力", """
            el('article[aria-label=战报阅读]') && text.includes('普通战报 · 不计排名') &&
            text.includes('雨停之前，她找到了同伴') && button('导出战报 JSON') &&
            !el('article[aria-label=战报阅读] a[href], article[aria-label=战报阅读] img[src^=http]')
        """.trimIndent())
        // innerText 也能读到白底白字。以面板在黑、白两种底色上的合成结果检查实际文字色。
        // 用 Canvas 解析 WebView 的计算样式，包括 oklch 和有透明度的颜色。
        expectPage("浅色和深色战报标题与正文对比度均达到 4.5", """
            (() => {
              const root = document.documentElement;
              const previous = root.dataset.colorMode;
              const panel = el('article[aria-label=战报阅读]');
              const heading = panel?.querySelector('h1,h2,h3');
              const body = all('article[aria-label=战报阅读] p').find(p => p.textContent.includes('雨停之前'));
              if (!previous || !heading || !body) return false;
              const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
              const paint = color => {
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 1, 1);
                const [r,g,b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, c => c / 255)
                  .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
                return .2126 * r + .7152 * g + .0722 * b + .05;
              };
              try {
                return ['light','dark'].every(mode => {
                  root.dataset.colorMode = mode;
                  return [heading, body].every(node => ['black','white'].every(base => {
                    paint(base);
                    const bg = paint(getComputedStyle(panel).backgroundColor);
                    const fg = paint(getComputedStyle(node).color);
                    return Math.max(bg, fg) / Math.min(bg, fg) >= 4.5;
                  }));
                });
              } finally { root.dataset.colorMode = previous; }
            })()
        """.trimIndent())
        confirm("离开未导出战报", "el('header button[aria-label=首页]')", "尚未保存的阵容")
        home()
        ensureNoReplay(server)
        open("设置", "el('form input[type=url]')?.value === '$base' && button('删除连接')")
    }

    // 只对本用例的专用模拟器和当前 WebView 执行。断开的是渲染进程，原生直连仍在传输。
    private fun recoverRenderer(server: ServerSocket) {
        phase("renderer")
        expectPage("离开原页面前未观察到外联", "window.finishMahoJourneyCheck?.() === true")
        lateinit var previous: Activity
        scenario.onActivity { activity ->
            previous = activity
            val view = findWebView(activity.window.decorView)
            assertTrue("没有终止本次渲染进程", view?.webViewRenderProcess?.terminate() == true)
        }
        val automation = instrumentation.uiAutomation
        waitUntil("渲染进程退出后出现原生恢复说明") {
            val root = automation.rootInActiveWindow ?: return@waitUntil false
            root.packageName == context.packageName &&
                root.findAccessibilityNodeInfosByText("页面已中断").isNotEmpty() &&
                root.findAccessibilityNodeInfosByText("重新选择文件").isNotEmpty() &&
                root.findAccessibilityNodeInfosByText("不会自动重发").isNotEmpty()
        }
        scenario.onActivity { assertTrue("旧 WebView 未移除", findWebView(it.window.decorView) == null) }
        ensureNoReplay(server)
        waitUntil("主动重新打开首页") {
            val root = automation.rootInActiveWindow ?: return@waitUntil false
            if (root.packageName != context.packageName) return@waitUntil false
            val retry = root.findAccessibilityNodeInfosByText("重新打开首页").singleOrNull()
            retry != null && retry.isVisibleToUser && retry.isEnabled && retry.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        }
        waitUntil("使用新的 Activity 和 WebView") {
            instrumentation.waitForIdleSync()
            previous.isDestroyed && automation.rootInActiveWindow?.packageName == context.packageName
        }
        home()
        watchLocalJourney()
        open("随笔", "text.includes('设备端测试') && !el('textarea').value && button('查看最近一次生成')")
        expectPage("手动读取同一请求", "click(button('查看最近一次生成'))")
        expectPage("取回中断前的片段，仍可停止",
            "text.includes('回环片段🌙') && text.includes('正在接收正文') && button('停止生成')")
        ensureNoReplay(server)
    }

    private fun testInterruptedWriting(server: ServerSocket, base: String, key: String) {
        expectPage("再次进入随笔", "click(button('打开随笔与最近一次生成'))")
        expectPage("随笔仍为本次连接", "text.includes('设备端测试 · host-sse') && el('textarea')")
        fill("准备中断前的随笔输入", "el('textarea')", "灯下的猫")
        expectPage("本机草稿默认关闭，主动选择本次保留",
            "text.includes('为这次随笔保留本机草稿') && click(el('input[type=checkbox]:not(:checked)'))")
        confirm("确认测试渲染中断", "button('开始生成')", base, "host-sse", "HTTP 明文", "作为草稿保存在本机")
        server.soTimeout = 10_000
        server.accept().use { socket ->
            replyWithPartialText(socket, key) {
                expectPage("界面重建前未观察到外联", "window.finishMahoJourneyCheck?.() === true")
                lateinit var previous: Activity
                scenario.onActivity { previous = it }
                scenario.recreate()
                scenario.onActivity { assertTrue("直连时界面未重建", it !== previous && previous.isDestroyed) }
                home()
                watchLocalJourney()
                open("随笔", """
                    text.includes('正在记录片段') && button('查看最近一次生成') && !el('textarea').value &&
                    !button('删除草稿') && !el('section[aria-label=直连结果提醒]')
                """.trimIndent())
                expectPage("重建后读取原直连", "click(button('查看最近一次生成'))")
                expectPage("重建后已收到原片段", "text.includes('回环片段🌙') && button('停止生成')")
                ensureNoReplay(server)
                recoverRenderer(server)
            }
        }
        expectPage("只有保留的片段，草稿不标为完整", "text.includes('部分正文') && button('取回草稿')")
        confirm("关闭取回的随笔", "el('header button[aria-label=首页]')", "本页输入和未导出的内容")
        home()
        open("随笔", "button('取回草稿') && !el('textarea').value && !text.includes('回环片段🌙')")
        expectPage("主动取回已保存的片段", "click(button('取回草稿'))")
        expectPage("同时恢复创作要求和片段", """
            el('textarea').value === '灯下的猫' && text.includes('回环片段🌙') &&
            text.includes('正文可能不完整') && text.includes('没有发送新请求')
        """.trimIndent())
        confirm("确认删除本机草稿", "button('删除草稿')", "删除本机随笔草稿")
        expectPage("删除后编辑框仍可用，下次不会自动保留",
            "text.includes('已删除本机草稿') && el('input[type=checkbox]:not(:checked)') && el('textarea').value === '灯下的猫'")
        confirm("关闭取回的草稿", "el('header button[aria-label=首页]')", "本页输入和未导出的内容")
        home()
        open("本地卡库", "text.includes('雾桥灯使')")
        backHome()
        open("角色历练", "el('section[aria-label=手牌]') && document.body.textContent.includes('本机自动保存')")
        backHome()
        ensureNoReplay(server)
        open("设置", "el('form input[type=url]')?.value === '$base' && !el('form input[type=password]').value && button('删除连接')")
    }

    private fun checkHostLog(key: String, marker: String) {
        val finish = "$marker-finish"
        Log.i("MahoHostTest", finish)
        val output = instrumentation.uiAutomation.executeShellCommand("logcat -d --pid=" + Process.myPid() + " -v raw")
        var startSeen = false
        var finishSeen = false
        var leaked = false
        var staleView = false
        var deadThread = false
        ParcelFileDescriptor.AutoCloseInputStream(output).bufferedReader().useLines { lines ->
            lines.forEach { line ->
                if (line.contains("$marker-start")) startSeen = true
                if (line.contains(finish)) finishSeen = true
                if (line.contains(key)) leaked = true
                if (line.contains("Application attempted to call on a destroyed WebView")) staleView = true
                if (line.contains("sending message to a Handler on a dead thread")) deadThread = true
            }
        }
        assertTrue("未能核验当前进程日志的完整起止标识", startSeen && finishSeen)
        assertFalse("测试用密钥出现在应用进程日志中", leaked)
        assertFalse("页面关闭后仍调用了已销毁的 WebView", staleView)
        assertFalse("页面关闭后仍向已退出的线程发送消息", deadThread)
    }

    private fun directWorkflow(server: ServerSocket) {
        val key = "fake-android-" + UUID.randomUUID()
        val marker = "host-sample-" + UUID.randomUUID()
        val base = "http://127.0.0.1:" + server.localPort + "/host/v1"
        Log.i("MahoHostTest", "$marker-start")
        val field = "all('section[aria-labelledby=connection] label')"
        fill("连接名称", "$field.find(l => l.textContent.includes('连接名称')).querySelector('input')", "设备端测试")
        fill("本机接口", "el('form input[type=url]')", base)
        fill("模型名称", "$field.find(l => l.textContent.includes('模型 ID')).querySelector('input')", "host-sse")
        fill("专用假密钥", "el('form input[type=password]')", key)
        expectPage("明文连接必须单独确认", """
            text.includes('HTTP 会明文传输密钥和内容') &&
            el('form input[type=checkbox]:required:not(:checked)') && !el('form').checkValidity()
        """.trimIndent())
        expectPage("仅同意测试回环地址", "click(el('form input[type=checkbox]'))")
        expectPage("保存测试连接", "el('form').checkValidity() && click(button('保存连接'))")
        expectPage("保存后密钥不回显",
            "text.includes('密钥已保存在本机') && !el('form input[type=password]').value && !text.includes('$key')")
        expectPage("默认直连不限时", "el('#direct-timeout')?.value === ''")
        fill("本机总时限", "el('#direct-timeout')", "120")
        expectPage("独立保存时限", "click(button('保存时限'))")
        expectPage("不要求重新填写密钥", "text.includes('之后的直连总时限为 120 秒') && text.includes('密钥已保存在本机')")
        expectPage("进入随笔", "click(button('打开随笔与最近一次生成'))")
        expectPage("随笔载入测试连接", "text.includes('设备端测试 · host-sse') && el('textarea')")
        fill("随笔输入", "el('textarea')", "灯下的猫")
        confirm("向回环服务生成", "button('开始生成')", base, "host-sse", "HTTP 明文", "直连总时限为 120 秒")
        server.soTimeout = 10_000
        server.accept().use { replyWithPartialText(it, key) }
        retry(server, base, key)
        phase("files")
        exportAndShare()
        confirm("离开未保存随笔", "el('header button[aria-label=返回]')", "本页输入和未导出的内容")
        expectPage("只清理本次测试创建的连接",
            "el('form input[type=url]')?.value === '$base' && text.includes('设备端测试') && !el('form input[type=password]').value")
        expectPage("时限重新读取", "el('#direct-timeout')?.value === '120'")
        fill("取消时限", "el('#direct-timeout')", "")
        expectPage("保存不限时", "click(button('保存时限'))")
        expectPage("后续请求恢复不限时", "text.includes('之后的直连不限时') && text.includes('密钥已保存在本机')")
        phase("creation")
        createAndBattle(server, base, key)
        phase("draft")
        testInterruptedWriting(server, base, key)
        confirm("删除测试连接", "button('删除连接')", "删除此连接和本机保存的密钥")
        expectPage("删除成功", "text.includes('已删除连接和密钥') && !button('删除连接')")
        expectPage("完整本地流程未观察到 WebView 外联", "window.finishMahoJourneyCheck?.() === true")
        checkHostLog(key, marker)
    }

    @Test(timeout = 180_000L)
    fun launchRoutesNativeStorageDeepLinksBackAndLoopbackGeneration() {
        requireCleanEmulator()
        val launcher = context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?: throw AssertionError("当前测试包没有真实启动入口")
        phase("launch")
        scenario = ActivityScenario.launch<Activity>(launcher)
        try {
            visitPages()
            phase("direct")
            val automation = instrumentation.uiAutomation
            val info = automation.serviceInfo
            val oldFlags = info.flags
            try {
                info.flags = oldFlags or AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                    AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                automation.serviceInfo = info
                ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { directWorkflow(it) }
            } finally {
                info.flags = oldFlags
                automation.serviceInfo = info
            }
        } finally {
            phase("closing")
            scenario.close()
        }
    }
}
