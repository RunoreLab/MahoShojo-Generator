package me.colanns.mahoshojo.mobile

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WebViewCompatibilityTest {
    @Test fun recoveryDistinguishesCrashFromReclamationAndExplainsBothFileOperations() {
        val crash = recoveryMessage(didCrash = true)
        val reclaimed = recoveryMessage(didCrash = false)
        assertTrue(crash.contains("更新系统 WebView") && !crash.contains("内存不足"))
        assertTrue(reclaimed.contains("可能是可用内存不足") && !reclaimed.contains("更新系统 WebView"))
        for (message in listOf(crash, reclaimed)) {
            assertTrue(message.contains("先核对") && message.contains("重新选择文件"))
            assertTrue(message.contains("目标文件") && message.contains("暂存提示"))
            assertTrue(message.contains("不会自动重发") && message.contains("停止请求"))
        }
    }

    @Test fun warnsOnlyForKnownOutdatedSystemProviders() {
        for (provider in listOf("com.android.webview", "com.google.android.webview")) {
            assertTrue(oldSystemWebView(provider, "74.0.3729.185"))
            assertTrue(oldSystemWebView(provider, "110.0.0.0"))
            assertFalse(oldSystemWebView(provider, "111.0.0.0"))
            assertFalse(oldSystemWebView(provider, "133.0.6943.137"))
            assertFalse(oldSystemWebView(provider, "unknown"))
            assertFalse(oldSystemWebView(provider, null))
        }
        assertFalse(oldSystemWebView("org.example.webview", "1.0"))
    }
}
