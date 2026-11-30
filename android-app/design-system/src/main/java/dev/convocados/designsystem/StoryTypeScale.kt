package dev.convocados.designsystem

/**
 * The event page's one type scale, shared by every platform. A screen picks a ROLE; it never picks a size.
 * Numbers mirror `src/components/event/story/typeScale.ts` on the web (1 rem = 16 sp): change one side and the
 * conformance test in `:app` and `StoryTypeScaleTest` here say so. Rendering stays platform-specific.
 *
 * Two weights only (400 and 700). Barlow Condensed is for numerals only: scores, the time, the date tile.
 */
enum class StoryTextRole(val sizeSp: Float, val weight: Int, val lineHeightEm: Float) {
    Title(24f, 700, 1.15f),
    Lead(19f, 700, 1.3f),
    Section(17f, 700, 1.3f),
    Body(17f, 400, 1.4f),
    Label(16f, 700, 1.25f),
    Caption(16f, 400, 1.4f),
    Fine(14f, 400, 1.4f),
}

/** The numeral face's sizes: the figures people read at a glance. */
enum class StoryNumeralRole(val sizeSp: Float, val lineHeightEm: Float) {
    /** The time of the game. */
    Xl(52f, 1f),
    /** Score steppers. */
    Lg(72f, 1f),
    /** The date numeral, a count. */
    Md(36f, 1f),
    /** Team names, list numbers, "/16". */
    Sm(20f, 1.2f),
}

object StoryTypeScale {
    const val NUMERAL_FAMILY = "Barlow Condensed"
    val allowedWeights: Set<Int> = setOf(400, 700)

    /** The scoreboard's numerals: the full card and the one-line strip are the same element at two sizes. */
    const val SCORE_BIG_SP = 72f
    const val SCORE_SMALL_SP = 32f
}
