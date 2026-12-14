package dev.convocados.wear.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.wear.compose.material3.FilledIconButton
import androidx.wear.compose.material3.LocalContentColor
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text

/**
 * The +/- control for a stepper (duration, alarm interval, kickoff nudge).
 *
 * A `CompactButton` here is 33dp wide and 32dp tall — two of the smallest
 * targets on the screen, wrapped around the only action that changes the
 * number. `FilledIconButton` is 52dp in both dimensions, which is what a
 * fingertip needs and what Material 3 for Wear already ships, so the glyph
 * stays the same and only the target grows.
 */
@Composable
fun WearStepButton(
    label: String,
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
) {
    FilledIconButton(
        onClick = onClick,
        modifier = modifier.semantics { this.contentDescription = contentDescription },
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.titleMedium,
        )
    }
}

/**
 * A full-width list row whose text wraps without bound.
 *
 * Wear's `Button` caps its content height internally: a label that needs
 * more than about two lines is ellipsised inside the pill, and long content
 * in the content lambda paints outside the pill altogether (both seen on
 * the 227dp/2x sweep goldens). That is fine for short fixed UI strings, but
 * user content — game titles, player and team names — has no bounded
 * length, so rows carrying it use this chip instead: the `PlayerChip`
 * pattern (clip + background + combinedClickable) generalised, growing
 * with its text inside the round-safe inset.
 *
 * [onClick] null renders a static row (a past result, a disabled winner).
 * A disabled row dims container and content here so every caller inherits
 * one disabled appearance ([dimWhenDisabled] false opts out for rows whose
 * disabled state is already carried by a text label, e.g. a queued add).
 * [inset] false is for rows already inside an inset parent (a half-width
 * destination button in a choice row).
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun WearListChip(
    label: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    enabled: Boolean = true,
    inset: Boolean = true,
    dimWhenDisabled: Boolean = true,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainerHigh,
    contentColor: Color = MaterialTheme.colorScheme.onSurface,
    secondaryLabel: (@Composable () -> Unit)? = null,
) {
    val clickable = if (onClick != null) {
        Modifier.combinedClickable(onClick = onClick, enabled = enabled, role = Role.Button)
    } else {
        Modifier
    }
    val dimmed = !enabled && dimWhenDisabled && onClick != null
    val effectiveContainer = if (dimmed) containerColor.copy(alpha = 0.55f) else containerColor
    val effectiveContent = if (dimmed) contentColor.copy(alpha = 0.6f) else contentColor
    Column(
        modifier = modifier
            .fillMaxWidth()
            .then(if (inset) Modifier.roundListInset() else Modifier)
            .clip(MaterialTheme.shapes.large)
            .background(effectiveContainer)
            .then(clickable)
            .heightIn(min = MIN_TOUCH_TARGET)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        CompositionLocalProvider(LocalContentColor provides effectiveContent) {
            label()
            if (secondaryLabel != null) {
                secondaryLabel()
            }
        }
    }
}

/**
 * A labelled switch row whose label wraps without bound.
 *
 * Wear's `SwitchButton` caps its label at 3 lines internally, so a label
 * that needs a fourth line at a large font scale is clipped inside the row
 * (CI caught "Keep screen on" sitting exactly on that boundary — wider
 * Linux font metrics tip it over). Same shape as [WearListChip] plus a
 * `Switch`, with the row itself toggleable so the whole row is the target
 * and TalkBack announces one switch with its full label.
 */
@Composable
fun WearSwitchRow(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .roundListInset()
            .clip(MaterialTheme.shapes.large)
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .heightIn(min = MIN_TOUCH_TARGET)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(12.dp))
        SwitchGraphic(checked = checked)
    }
}

/**
 * The switch track/thumb. Wear Material3 1.7 exposes no standalone
 * `Switch` (only `SwitchButton`, whose label cap is the problem above), so
 * the graphic is drawn here and cleared from semantics — the row's
 * toggleable carries the switch role and state.
 */
@Composable
private fun SwitchGraphic(checked: Boolean) {
    val trackColor = if (checked) {
        MaterialTheme.colorScheme.primary
    } else {
        // Darker than the row's surfaceContainerHigh so the off track keeps
        // a visible boundary instead of dissolving into the row.
        MaterialTheme.colorScheme.surfaceContainerLow
    }
    val thumbColor = if (checked) {
        MaterialTheme.colorScheme.onPrimary
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant
    }
    Box(
        modifier = Modifier
            .size(width = 44.dp, height = 28.dp)
            .clip(CircleShape)
            .background(trackColor)
            .border(
                width = 1.dp,
                color = if (checked) trackColor else MaterialTheme.colorScheme.outlineVariant,
                shape = CircleShape,
            )
            .clearAndSetSemantics {},
        contentAlignment = if (checked) Alignment.CenterEnd else Alignment.CenterStart,
    ) {
        Box(
            Modifier
                .padding(horizontal = 3.dp)
                .size(22.dp)
                .clip(CircleShape)
                .background(thumbColor),
        )
    }
}

/**
 * A band of equal-width choices spanning the row's round-safe width.
 *
 * Three separately-sized pills on a 227dp round display overflow the bezel and
 * leave the outer two hard to hit; equal thirds always fit and always clear
 * [MIN_TOUCH_TARGET].
 */
@Composable
fun WearChoiceRow(
    modifier: Modifier = Modifier,
    arrangement: Arrangement.Horizontal = Arrangement.spacedBy(4.dp),
    verticalAlignment: Alignment.Vertical = Alignment.CenterVertically,
    content: @Composable RowScope.() -> Unit,
) {
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = arrangement,
        verticalAlignment = verticalAlignment,
        content = content,
    )
}
