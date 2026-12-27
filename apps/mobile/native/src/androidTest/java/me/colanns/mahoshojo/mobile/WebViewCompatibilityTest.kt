package me.colanns.mahoshojo.mobile

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WebViewCompatibilityTest {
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
