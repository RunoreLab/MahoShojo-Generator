package me.colanns.mahoshojo.mobile

import android.content.Intent
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MobileLinksTest {
    @Test fun requiresExactNonPrivilegedDestinationAndConsumesOnce() {
        val links = MobileLinks("maho-test")
        for (raw in listOf(
            "maho-other://open/name", "maho-test://evil/name", "maho-test://open/name?key=a",
            "maho-test://open/name#", "maho-test://open/%6eame", "maho-test://open/../name",
            "maho-test://open@evil/name", "maho-test://user@open/name", "maho-test://open:80/name",
            "maho-test://open/settings", "maho-test://open/directStart", "https://open/name"
        )) {
            links.receive(Intent(Intent.ACTION_VIEW, Uri.parse(raw)))
            assertTrue(links.take().isNull("path"))
        }
        val uri = Uri.parse("maho-test://open/local-library")
        links.receive(Intent(Intent.ACTION_SEND, uri))
        assertTrue(links.take().isNull("path"))
        links.receive(Intent(Intent.ACTION_VIEW, uri))
        assertEquals("/local-library", links.take().getString("path"))
        assertTrue(links.take().isNull("path"))
    }
}
