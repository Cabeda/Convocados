package dev.convocados.ui.screen.event

import dev.convocados.ui.screen.event.story.assignmentAdvancedSinceOpen
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A sticky assign-generation must not close a picker reopened after rotation (#2449). */
class WhoCollectsGenerationTest {
    @Test fun `a genuinely new assignment closes the picker`() {
        assertTrue(assignmentAdvancedSinceOpen(1, 0))
        assertTrue(assignmentAdvancedSinceOpen(2, 1))
    }

    @Test fun `a stale generation from an earlier assignment leaves a reopened picker alone`() {
        // Rotation/process death restores chooseOpen, chosenId and the generation seen at open;
        // the ViewModel's count is still 1. It must not clear the in-progress pick.
        assertFalse(assignmentAdvancedSinceOpen(1, 1))
        assertFalse(assignmentAdvancedSinceOpen(0, 0))
    }
}
