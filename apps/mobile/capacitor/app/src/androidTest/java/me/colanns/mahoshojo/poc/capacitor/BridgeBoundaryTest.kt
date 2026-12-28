package me.colanns.mahoshojo.poc.capacitor

import android.net.Uri
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.getcapacitor.plugin.WebView
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BridgeBoundaryTest {
    @Test fun registersOnlyBundledContentAndNoGenericTransport() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                val bridge = activity.bridge
                assertTrue("未使用具备生命周期保护的页面", bridge.webView is PageWebView)
                assertNull(bridge.getPlugin("CapacitorHttp"))
                assertNull(bridge.getPlugin("CapacitorCookies"))
                assertNull(bridge.getPlugin("SystemBars"))
                assertTrue(bridge.getPlugin("Maho").instance is MahoPlugin)
                assertTrue(bridge.getPlugin("WebView").instance is BundledAssetsOnly)
                assertFalse(bridge.getPlugin("WebView").instance is WebView)
            }
        }
    }

    @Test fun deniesExternalOriginsAndLocalServerProxyRoutes() {
        assertTrue(allowedAsset(Uri.parse("https://localhost/assets/app.js")))
        for (url in listOf(
            "http://localhost/", "https://example.org/index.html", "https://u@localhost/",
            "https://localhost:9999/", "https://localhost/_capacitor_file_/x",
            "https://localhost/_capacitor_content_/x", "https://localhost/_capacitor_http_interceptor_",
            "https://localhost/%5fcapacitor_file_/x", "https://localhost/a/%2e%2e/_capacitor_file_/x",
            "file:///x", "content://localhost/"
        )) assertFalse(allowedAsset(Uri.parse(url)))
    }
}
