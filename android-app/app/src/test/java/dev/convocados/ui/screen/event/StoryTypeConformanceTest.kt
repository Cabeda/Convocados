package dev.convocados.ui.screen.event

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The event page's composables pick a type ROLE (`StoryTextRole`, `StoryNumeralRole`) and never a raw size or
 * weight: this is the Android twin of `src/test/storyTypeScale.test.ts`. A story file that sets `fontSize`
 * or a `.sp` literal fails the build, so the page cannot drift from the shared scale.
 */
class StoryTypeConformanceTest {
    private val storyDir = File("src/main/java/dev/convocados/ui/screen/event/story")

    @Test fun `story composables set no raw font size`() {
        val files = storyDir.listFiles { f -> f.extension == "kt" }.orEmpty()
        assertTrue("story sources not found from ${File(".").absolutePath}", files.isNotEmpty())
        val offenders = files.flatMap { file ->
            file.readLines().withIndex().filter { (_, line) ->
                val code = line.substringBefore("//")
                Regex("""fontSize\s*=""").containsMatchIn(code) || Regex("""\b\d+(\.\d+)?\.sp\b""").containsMatchIn(code)
            }.map { "${file.name}:${it.index + 1}: ${it.value.trim()}" }
        }
        assertTrue("Raw font sizes in story files (use a StoryTextRole):\n" + offenders.joinToString("\n"), offenders.isEmpty())
    }

    @Test fun `the guard can fail`() {
        val sample = "Text(\"x\", fontSize = 12.sp)"
        assertTrue(Regex("""fontSize\s*=""").containsMatchIn(sample))
        assertTrue(Regex("""\b\d+(\.\d+)?\.sp\b""").containsMatchIn("val a = 14.sp"))
    }
}
