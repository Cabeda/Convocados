package dev.convocados.ui.screen.event

import dev.convocados.data.api.Player
import dev.convocados.data.api.UserProfile
import dev.convocados.ui.screen.event.story.claimableRow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** "That's you?": who is offered the claim. A port of `nameRow` in `src/components/event/story/NextGame.tsx`. */
class ClaimLogicTest {
    private val me = UserProfile(id = "me", name = "João Silva", email = "j@x.test")
    private fun player(id: String, name: String, userId: String? = null) = Player(id = id, name = name, order = 0, userId = userId)

    @Test fun `an unlinked row under the viewer's name can be claimed`() {
        val roster = listOf(player("a", "Ana"), player("b", "joao silva"))
        assertEquals("b", claimableRow(roster, me)?.id)
    }

    @Test fun `the name match ignores case and accents`() {
        assertEquals("b", claimableRow(listOf(player("b", "JOAO SILVA")), me)?.id)
    }

    @Test fun `a viewer who already has a linked row is never offered a claim`() {
        val roster = listOf(player("a", "João Silva", userId = "me"), player("b", "João Silva"))
        assertNull(claimableRow(roster, me))
    }

    @Test fun `a row linked to someone else's account is never claimable by name`() {
        assertNull(claimableRow(listOf(player("a", "João Silva", userId = "other")), me))
    }

    @Test fun `nobody signed out and nobody without a name is offered a claim`() {
        val roster = listOf(player("a", "João Silva"))
        assertNull(claimableRow(roster, null))
        assertNull(claimableRow(roster, me.copy(name = "  ")))
    }

    @Test fun `no row under the viewer's name means nothing to claim`() {
        assertNull(claimableRow(listOf(player("a", "Ana")), me))
    }
}
