package dev.convocados.ui.screen.event

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import dev.convocados.R
import dev.convocados.data.api.TeamResult
import dev.convocados.designsystem.StoryNumeralRole
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.screen.event.story.PitchGeometry
import dev.convocados.ui.screen.event.story.PitchHalfInput
import dev.convocados.ui.screen.event.story.PitchMarkerBox
import dev.convocados.ui.screen.event.story.PitchMetrics
import dev.convocados.ui.screen.event.story.layoutPitch
import dev.convocados.ui.screen.event.story.shortNames
import dev.convocados.ui.theme.style
import kotlin.math.roundToInt

private data class FieldDrag(val name: String, val fromTeam: Int, val offset: Offset)

/**
 * Pitch view of the drawn teams: one half per team, stacked, the first team defending the top goal and attacking down,
 * the second the bottom goal and attacking up, so the two meet at the halfway line. Each half is its formation's
 * lines (goalkeeper, defence, midfield, attack) and each line a row of equal-width markers that wraps into balanced
 * rows on a narrow screen. Every marker is drawn at the rectangle [layoutPitch] computed, so none can overlap (see
 * `PitchLayoutTest`); the pitch grows with its content.
 *
 * A tap moves a person to the other team; dragging a marker across the halfway line does the same.
 */
@Composable
fun TeamFieldView(
    teams: List<TeamResult>,
    sport: String?,
    ratings: Map<String, Int>?,
    playerIds: Map<String, String>,
    canEdit: Boolean,
    onMove: (playerId: String, playerName: String, toTeamOne: Boolean) -> Unit,
    modifier: Modifier = Modifier,
    /** What each team is called ("Team 1" until the group chose a name); defaults to the stored names. */
    labels: List<String>? = null,
    viewerTeam: Int? = null,
    viewerName: String? = null,
    /** The person's preferred position by name (GK, DEF, MID, FWD); empty when positions are off. */
    positions: Map<String, String> = emptyMap(),
) {
    if (teams.size != 2) return
    val density = LocalDensity.current
    var drag by remember { mutableStateOf<FieldDrag?>(null) }
    val chalk = MaterialTheme.colorScheme.primary.copy(alpha = 0.4f)
    val wash = MaterialTheme.colorScheme.primary.copy(alpha = 0.11f)

    BoxWithConstraints(modifier.fillMaxWidth()) {
        val hasSubline = ratings != null || positions.isNotEmpty()
        val geometry = remember(teams, sport, labels, maxWidth.value, density.fontScale, canEdit, hasSubline) {
            layoutPitch(
                halves = teams.mapIndexed { i, team ->
                    PitchHalfInput(i, labels?.getOrNull(i) ?: team.name, resolveFormation(sport, team.formation), team.members)
                },
                pitchWidth = maxWidth.value,
                fontScale = density.fontScale,
                canEdit = canEdit,
                hasSubline = hasSubline,
            )
        }
        val names = remember(teams) { teams.flatMap { t -> t.members.map { it.name } } }
        val shorts = remember(names) { names.zip(shortNames(names)).toMap() }

        Box(
            Modifier
                .align(Alignment.TopCenter)
                .width(geometry.width.dp)
                .height(geometry.height.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(wash)
                .border(2.dp, chalk, RoundedCornerShape(16.dp))
                .testTag("team-field"),
        ) {
            // The halfway line and the centre circle: under the markers, never over a name.
            geometry.halfway?.let { r ->
                Box(
                    Modifier
                        .offset(r.left.dp, r.top.dp)
                        .size(r.width.dp, r.height.dp)
                        .clearAndSetSemantics {}
                        .drawBehind {
                            val y = size.height / 2f
                            drawLine(chalk, Offset(0f, y), Offset(size.width, y), strokeWidth = 2.dp.toPx())
                            drawCircle(chalk, radius = 22.dp.toPx(), center = Offset(size.width / 2f, y), style = Stroke(2.dp.toPx()))
                        },
                )
            }
            geometry.halves.forEachIndexed { index, r ->
                val dropping = drag != null && drag!!.fromTeam != index &&
                    geometry.teamAt(dragCenterY(geometry, drag!!, density.density)) == index
                Box(
                    Modifier
                        .offset(r.left.dp, r.top.dp)
                        .size(r.width.dp, r.height.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (dropping) MaterialTheme.colorScheme.primary.copy(alpha = 0.2f) else Color.Transparent)
                        .testTag("field-half-$index"),
                )
            }
            geometry.headers.forEach { header ->
                val team = teams[header.teamIndex]
                val label = labels?.getOrNull(header.teamIndex) ?: team.name
                val mine = viewerTeam == header.teamIndex
                val avg = ratings?.takeIf { team.members.isNotEmpty() }?.let { map -> team.members.sumOf { map[it.name] ?: 1000 } / team.members.size }
                Row(
                    Modifier
                        .offset(header.rect.left.dp, header.rect.top.dp)
                        .size(header.rect.width.dp, header.rect.height.dp)
                        .testTag("field-header-${header.teamIndex}"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        label,
                        style = StoryNumeralRole.Sm.style(),
                        color = if (mine) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onBackground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false).semantics { heading() },
                    )
                    Text(
                        pluralCount(team.members.size),
                        style = StoryTextRole.Fine.style(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                    if (avg != null) {
                        Text(
                            stringResource(R.string.story_tb_rating, avg),
                            style = StoryTextRole.Fine.style(),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                }
            }
            geometry.markers.forEach { box ->
                val member = box.spot.member
                if (member == null) {
                    EmptySpot(box, chalk)
                } else {
                    val teamLabelOther = labels?.getOrNull(1 - box.teamIndex) ?: teams[1 - box.teamIndex].name
                    val id = playerIds[member.name]
                    PitchMarker(
                        box = box,
                        shown = shorts[member.name] ?: member.name,
                        full = member.name,
                        me = viewerTeam == box.teamIndex && !viewerName.isNullOrEmpty() && member.name == viewerName,
                        rating = ratings?.get(member.name),
                        position = positions[member.name],
                        otherTeamLabel = teamLabelOther,
                        movable = canEdit && id != null,
                        dragging = drag?.takeIf { it.name == member.name },
                        onDragStart = { drag = FieldDrag(member.name, box.teamIndex, Offset.Zero) },
                        onDrag = { delta -> drag = drag?.let { it.copy(offset = it.offset + delta) } },
                        onDragEnd = {
                            val active = drag
                            drag = null
                            if (active != null && id != null) {
                                val target = geometry.teamAt(dragCenterY(geometry, active, density.density))
                                if (target != active.fromTeam) onMove(id, active.name, target == 0)
                            }
                        },
                        onDragCancel = { drag = null },
                        onTap = { if (id != null) onMove(id, member.name, tapMovesToTeamOne(box.teamIndex)) },
                    )
                }
            }
        }
    }
}

/** Where a dragged marker's centre is, in dp from the top of the pitch. */
private fun dragCenterY(geometry: PitchGeometry, drag: FieldDrag, density: Float): Float {
    val box = geometry.markers.firstOrNull { it.spot.member?.name == drag.name && it.teamIndex == drag.fromTeam }
    return (box?.rect?.centerY ?: 0f) + drag.offset.y / density
}

@Composable
private fun pluralCount(n: Int): String =
    if (n == 1) stringResource(R.string.story_tb_player_count_one, n) else stringResource(R.string.story_tb_player_count_other, n)

@Composable
private fun EmptySpot(box: PitchMarkerBox, chalk: Color) {
    val r = box.rect
    Box(
        Modifier
            .offset(r.left.dp, r.top.dp)
            .size(r.width.dp, r.height.dp)
            .clearAndSetSemantics {}
            .drawBehind {
                drawRoundRect(
                    color = chalk,
                    cornerRadius = CornerRadius(12.dp.toPx(), 12.dp.toPx()),
                    style = Stroke(width = 1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(14f, 10f))),
                )
            }
            .testTag("field-slot-${box.teamIndex}-${box.spot.slot}"),
    )
}

@Composable
private fun PitchMarker(
    box: PitchMarkerBox,
    shown: String,
    full: String,
    me: Boolean,
    rating: Int?,
    position: String?,
    otherTeamLabel: String,
    movable: Boolean,
    dragging: FieldDrag?,
    onDragStart: () -> Unit,
    onDrag: (Offset) -> Unit,
    onDragEnd: () -> Unit,
    onDragCancel: () -> Unit,
    onTap: () -> Unit,
) {
    val r = box.rect
    val youTag = stringResource(R.string.story_ng_you_tag)
    val moveLabel = stringResource(R.string.story_tb_move_to, full, otherTeamLabel)
    val ratingSpoken = rating?.let { stringResource(R.string.story_tb_rating, it) }
    val sub = listOfNotNull(position, rating?.toString()).joinToString(" ")
    val shape = RoundedCornerShape(12.dp)
    // Drag first so a real drag consumes the gesture; a tap never crosses touch slop, so it falls through to the tap detector.
    val gestures = if (movable) {
        Modifier
            .pointerInput(full) {
                detectDragGestures(
                    onDragStart = { onDragStart() },
                    onDrag = { change, delta -> change.consume(); onDrag(delta) },
                    onDragEnd = { onDragEnd() },
                    onDragCancel = { onDragCancel() },
                )
            }
            .pointerInput(full) { detectTapGestures(onTap = { onTap() }) }
    } else {
        Modifier
    }
    Column(
        Modifier
            .offset(r.left.dp, r.top.dp)
            .offset { IntOffset(dragging?.offset?.x?.roundToInt() ?: 0, dragging?.offset?.y?.roundToInt() ?: 0) }
            .size(r.width.dp, r.height.dp)
            .zIndex(if (dragging != null) 2f else 1f)
            .alpha(if (dragging != null) 0.85f else 1f)
            .shadow(1.dp, shape)
            .clip(shape)
            .background(if (me) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface)
            .border(1.dp, if (me) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, shape)
            .then(gestures)
            .padding(horizontal = 4.dp, vertical = 4.dp)
            .clearAndSetSemantics {
                val spoken = listOfNotNull(full + if (me) " ($youTag)" else "", ratingSpoken, position).joinToString(", ")
                contentDescription = if (movable) "$moveLabel${if (me) " ($youTag)" else ""}" else spoken
                testTag = "field-player-$full"
                if (movable) {
                    role = Role.Button
                    onClick(label = moveLabel) { onTap(); true }
                }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        val ink = if (me) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface
        Text(
            shown,
            style = StoryTextRole.Caption.style().copy(fontWeight = if (me) FontWeight.Bold else FontWeight.Normal),
            color = ink,
            textAlign = TextAlign.Center,
            maxLines = PitchMetrics.MAX_NAME_LINES,
            overflow = TextOverflow.Ellipsis,
        )
        if (sub.isNotEmpty()) {
            Text(sub, style = StoryNumeralRole.Sm.style(), color = ink, textAlign = TextAlign.Center, maxLines = 1)
        }
    }
}

/** A tap moves the player to the half they are not on: 0 -> team two, 1 -> team one. */
internal fun tapMovesToTeamOne(teamIndex: Int): Boolean = teamIndex != 0
