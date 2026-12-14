package dev.convocados.ui.theme

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import dev.convocados.designsystem.MatchDayTokens

/** The match-day emphasis role, shared by Games and Match Detail. */
@Composable
internal fun MatchDaySurface(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val brandedDark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(MatchDayTokens.RADIUS.dp),
        color = Color(if (brandedDark) MatchDayTokens.DARK_CONTAINER else MatchDayTokens.LIGHT_CONTAINER),
        contentColor = Color(if (brandedDark) MatchDayTokens.DARK_ON_CONTAINER else MatchDayTokens.LIGHT_ON_CONTAINER),
    ) {
        Column(
            modifier = Modifier.padding(MatchDayTokens.INSET.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            content = content,
        )
    }
}
