package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.Player
import dev.convocados.designsystem.StoryNumeralRole
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.style

/** "Line-up" at the left, "9/16" at the right: how many are in, said once, as text (never a row of circles). */
@Composable
fun LineupHeader(count: Int, max: Int, modifier: Modifier = Modifier) {
    val spoken = stringResource(R.string.story_ng_lineup_aria, count, max)
    Row(
        modifier.fillMaxWidth().heightIn(min = 44.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            stringResource(R.string.story_lineup_heading),
            style = StoryTextRole.Section.style(),
            modifier = Modifier.semantics { heading() },
        )
        Row(verticalAlignment = Alignment.Bottom, modifier = Modifier.clearAndSetSemantics { contentDescription = spoken; testTag = "lineup-count" }) {
            Text(count.toString(), style = StoryNumeralRole.Md.style())
            Text("/$max", style = StoryNumeralRole.Sm.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun positionText(position: String?): String? = when (position) {
    "GK" -> stringResource(R.string.position_gk)
    "DEF" -> stringResource(R.string.position_def)
    "MID" -> stringResource(R.string.position_mid)
    "FWD" -> stringResource(R.string.position_fwd)
    else -> null
}

/**
 * The names, full, one per row: a number, the name, and (for the person who may) a way to take them off. No avatars,
 * no initials, no repeated names. The viewer's own row is in the primary colour and bold.
 */
@Composable
fun RosterRows(
    players: List<Player>,
    viewerId: String?,
    removeRuleOf: (Player) -> RemoveRule,
    onRemove: (Player) -> Unit,
    onProfile: (String) -> Unit,
    modifier: Modifier = Modifier,
    numberFrom: Int = 1,
    tag: String = "lineup-list",
    /** False for a list that is not an order (people not in a team yet). */
    numbered: Boolean = true,
    /** The row the viewer is asked "That's you?" about (see [claimableRow]); it gets a "That's me" button. */
    claimId: String? = null,
    claimBusy: Boolean = false,
    onClaim: () -> Unit = {},
) {
    Column(modifier.fillMaxWidth().testTag(tag)) {
        players.forEachIndexed { i, player ->
            val me = !viewerId.isNullOrEmpty() && player.userId == viewerId
            val rule = removeRuleOf(player)
            val tint = if (me) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onBackground
            val youTag = stringResource(R.string.story_ng_you_tag)
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .let { m -> player.userId?.let { id -> m.clickable { onProfile(id) } } ?: m }
                    .semantics(mergeDescendants = true) {},
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (numbered) {
                    Text(
                        (numberFrom + i).toString(),
                        style = StoryNumeralRole.Sm.style(),
                        color = if (me) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.width(32.dp).clearAndSetSemantics {},
                    )
                }
                Text(
                    player.name,
                    style = StoryTextRole.Body.style().copy(fontWeight = if (me) FontWeight.Bold else FontWeight.Normal),
                    color = tint,
                    modifier = Modifier.weight(1f).semantics { if (me) contentDescription = "${player.name} ($youTag)" },
                )
                if (player.autoConfirmed) {
                    Text(
                        stringResource(R.string.story_ng_confirmed_auto),
                        style = StoryTextRole.Fine.style(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 8.dp),
                    )
                }
                positionText(player.position)?.let {
                    Text(it, style = StoryTextRole.Fine.style(), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 8.dp))
                }
                if (claimId != null && player.id == claimId) {
                    TextButton(onClick = onClaim, enabled = !claimBusy, modifier = Modifier.heightIn(min = 44.dp).testTag("claim-mine")) {
                        Text(stringResource(R.string.story_ng_claim_mine), style = StoryTextRole.Label.style())
                    }
                }
                if (rule != RemoveRule.None) {
                    IconButton(onClick = { onRemove(player) }, modifier = Modifier.size(44.dp)) {
                        Icon(
                            Icons.Default.Close,
                            stringResource(R.string.remove),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }
    }
}

/** The bench: a numbered queue under the same heading style. */
@Composable
fun BenchList(
    players: List<Player>,
    viewerId: String?,
    removeRuleOf: (Player) -> RemoveRule,
    onRemove: (Player) -> Unit,
    onProfile: (String) -> Unit,
    modifier: Modifier = Modifier,
    claimId: String? = null,
    claimBusy: Boolean = false,
    onClaim: () -> Unit = {},
) {
    Column(modifier.fillMaxWidth().testTag("bench")) {
        Text(
            stringResource(R.string.story_ng_bench_heading, players.size),
            style = StoryTextRole.Section.style(),
            modifier = Modifier.heightIn(min = 44.dp).semantics { heading() },
        )
        RosterRows(players, viewerId, removeRuleOf, onRemove, onProfile, tag = "bench-list", claimId = claimId, claimBusy = claimBusy, onClaim = onClaim)
    }
}

/**
 * The open places AND the way to fill one, in one dashed capsule: "＋ Add a friend" at the left, what is left at the
 * right. The dashes say "room for someone"; they are the only dashes on the page.
 */
@Composable
fun AddCapsule(spotsLeft: Int, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val line = MaterialTheme.colorScheme.outline
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(50))
            .clickable(onClick = onOpen)
            .drawBehind {
                drawRoundRect(
                    color = line,
                    cornerRadius = CornerRadius(size.height / 2, size.height / 2),
                    style = Stroke(width = 1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(14f, 10f))),
                )
            }
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .testTag("add-capsule"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f)) {
            Icon(Icons.Default.Add, null, modifier = Modifier.size(24.dp))
            Text(stringResource(R.string.story_ng_add_friend), style = StoryTextRole.Label.style())
        }
        Text(
            when (spotsLeft) {
                0 -> stringResource(R.string.story_ng_spots_full_bench)
                1 -> stringResource(R.string.story_ng_spot_left_one)
                else -> stringResource(R.string.story_ng_spots_left, spotsLeft)
            },
            style = StoryTextRole.Caption.style(),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.End,
            modifier = Modifier.padding(start = 12.dp).testTag("spots-left"),
        )
    }
}

/** Pending invites and declines, collapsed into one line: "2 invited · 1 can't make it". The list opens under it. */
@Composable
fun WaitingRow(counts: WaitingCounts, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    if (!counts.any) return
    var open by rememberSaveable { mutableStateOf(false) }
    val summary = listOfNotNull(
        if (counts.invited > 0) stringResource(R.string.story_ng_waiting_invited, counts.invited) else null,
        if (counts.declined > 0) stringResource(R.string.story_ng_waiting_declined, counts.declined) else null,
    ).joinToString(" · ")
    Column(modifier.fillMaxWidth().testTag("waiting")) {
        TextButton(onClick = { open = !open }, modifier = Modifier.heightIn(min = 44.dp)) {
            Text(summary, style = StoryTextRole.Label.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
            Icon(if (open) Icons.Default.ExpandLess else Icons.Default.ExpandMore, null, modifier = Modifier.padding(start = 4.dp).size(20.dp))
        }
        if (open) content()
    }
}
