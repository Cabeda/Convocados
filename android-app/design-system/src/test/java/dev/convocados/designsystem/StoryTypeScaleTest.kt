package dev.convocados.designsystem

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StoryTypeScaleTest {
    @Test fun `text roles use only the two story weights`() {
        StoryTextRole.entries.forEach { assertTrue("${it.name} weight", it.weight in StoryTypeScale.allowedWeights) }
    }

    @Test fun `text roles step down from the title and never go below the fine print`() {
        val sizes = listOf(StoryTextRole.Title, StoryTextRole.Lead, StoryTextRole.Section, StoryTextRole.Label, StoryTextRole.Fine).map { it.sizeSp }
        assertEquals(sizes.sortedDescending(), sizes)
        assertTrue(StoryTextRole.entries.all { it.sizeSp >= 14f })
    }

    @Test fun `section and body share a size so a heading and a name sit on one line height family`() {
        assertEquals(StoryTextRole.Section.sizeSp, StoryTextRole.Body.sizeSp, 0f)
    }

    @Test fun `the strip scores are smaller than the card scores`() {
        assertTrue(StoryTypeScale.SCORE_SMALL_SP < StoryTypeScale.SCORE_BIG_SP)
    }

    @Test fun `numeral sizes are ordered`() {
        val s = listOf(StoryNumeralRole.Lg, StoryNumeralRole.Xl, StoryNumeralRole.Md, StoryNumeralRole.Sm).map { it.sizeSp }
        assertEquals(s.sortedDescending(), s)
    }
}
