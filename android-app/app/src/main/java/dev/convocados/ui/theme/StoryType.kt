package dev.convocados.ui.theme

import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import dev.convocados.R
import dev.convocados.designsystem.StoryNumeralRole
import dev.convocados.designsystem.StoryTextRole

/**
 * Barlow Condensed (OFL), bundled in `res/font`: latin, semibold + bold. It is for numerals only (scores, the time,
 * the date tile), the same rule as the web page. Everything else stays in the system face.
 */
val NumeralFontFamily = FontFamily(
    Font(R.font.barlow_condensed_semibold, FontWeight.SemiBold),
    Font(R.font.barlow_condensed_bold, FontWeight.Bold),
)

/** The phone's rendering of a shared [StoryTextRole]: a screen picks a role, never a size. */
fun StoryTextRole.style(): TextStyle = TextStyle(
    fontSize = sizeSp.sp,
    fontWeight = FontWeight(weight),
    lineHeight = (sizeSp * lineHeightEm).sp,
)

/** The phone's rendering of a shared [StoryNumeralRole]: tabular, so a changing score never jitters. */
fun StoryNumeralRole.style(): TextStyle = TextStyle(
    fontFamily = NumeralFontFamily,
    fontWeight = FontWeight.Bold,
    fontSize = sizeSp.sp,
    lineHeight = (sizeSp * lineHeightEm).sp,
    fontFeatureSettings = "tnum",
)

/** A score at an explicit design-system size (the card and the strip are the same element at two sizes). */
fun scoreStyle(small: Boolean): TextStyle = TextStyle(
    fontFamily = NumeralFontFamily,
    fontWeight = FontWeight.Bold,
    fontSize = (if (small) dev.convocados.designsystem.StoryTypeScale.SCORE_SMALL_SP else dev.convocados.designsystem.StoryTypeScale.SCORE_BIG_SP).sp,
    lineHeight = 1.em,
    fontFeatureSettings = "tnum",
)
