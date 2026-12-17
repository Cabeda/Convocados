package dev.convocados.ui.screen.login

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * #2326: magic-link sign-in was removed. The phone login screen offers only
 * email sign-in and sign-up (plus the Google and passkey buttons) — a future
 * reintroduction of the third mode would fail here at compile/test time.
 */
class LoginModeTest {
    @Test
    fun `only email sign-in and sign-up modes remain`() {
        assertEquals(listOf(LoginMode.SIGN_IN, LoginMode.SIGN_UP), LoginMode.values().toList())
    }
}
