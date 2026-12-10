package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.StakesPreview
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.screen.rankings.RankTierNames
import dev.convocados.ui.screen.seasons.formatRpDelta
import dev.convocados.ui.theme.style

/**
 * "What's at stake": the season's standings under each possible result, in a bottom sheet. A port of `StakesSheet.tsx`.
 * Whoever plays in the season sees it; the Rank movement it shows is the viewer's own, never anyone else's.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun StakesSheet(
    data: StakesPreview,
    scenarioIndex: Int,
    onScenario: (Int) -> Unit,
    teamNames: Pair<String, String>,
    /** The Crew of a lineup name, shown beside it; null for none. */
    crewOf: (String) -> String?,
    /** The viewer's stake per name, live for the lineups as they are now. */
    stakes: Map<String, PlayerStakeView>,
    /** Live round score per Crew while a move is still being confirmed by the server. */
    liveCrewScore: Map<String, Double>,
    /** The lineup names behind [liveCrewScore], from the same current lineup. */
    liveCrewMembers: Map<String, List<String>>,
    onDismiss: () -> Unit,
) {
    val scenario = data.scenarioAt(scenarioIndex)
    val mine = stakes[data.viewerName]
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.navigationBarsPadding().padding(horizontal = 20.dp).testTag("stakes-sheet")) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.story_stakes_title),
                    style = StoryTextRole.Section.style(),
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                IconButton(onClick = onDismiss, modifier = Modifier.size(44.dp).testTag("stakes-close")) {
                    Icon(Icons.Default.Close, stringResource(R.string.story_ng_close_aria))
                }
            }
            Column(Modifier.verticalScroll(rememberScrollState()).fillMaxWidth().padding(bottom = 16.dp)) {
                if (data.roundAvailable && scenario != null) {
                    val title = stringResource(R.string.story_stakes_title)
                    Column(Modifier.selectableGroup().padding(vertical = 8.dp).semantics { contentDescription = title }) {
                        data.scenarios.forEachIndexed { index, s ->
                            val label = when (s.outcome) {
                                "teamOne" -> stringResource(R.string.story_stakes_outcome_one, teamNames.first)
                                "teamTwo" -> stringResource(R.string.story_stakes_outcome_two, teamNames.second)
                                else -> stringResource(R.string.story_stakes_outcome_draw)
                            }
                            val selected = s.outcome == scenario.outcome
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .selectable(selected = selected, role = Role.RadioButton, onClick = { onScenario(index) })
                                    .testTag("stakes-outcome-${s.outcome}"),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RadioButton(selected = selected, onClick = null)
                                Text(label, style = StoryTextRole.Label.style(), modifier = Modifier.padding(start = 12.dp))
                            }
                        }
                    }
                    val crews = scenario.crews.sortedBy { it.positionAfter }
                    val membersByCrew = crews.associate { c ->
                        c.crewId to if (liveCrewScore.containsKey(c.crewId)) liveCrewMembers[c.crewId].orEmpty() else countedMembers(scenario, c.crewId)
                    }
                    CrewTable(data, crews.map { c ->
                        CrewChip(c.crewId, c.name, liveCrewScore[c.crewId] ?: c.roundScore.toDouble(), c.positionAfter, c.passed)
                    }, membersByCrew)
                } else {
                    Text(
                        stringResource(R.string.story_stakes_no_round, data.roundsCounted),
                        style = StoryTextRole.Caption.style(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 8.dp).testTag("stakes-no-round"),
                    )
                }
                if (mine != null && data.rankEnabled) {
                    Text(
                        yourResultLine(mine),
                        style = StoryTextRole.Caption.style(),
                        modifier = Modifier.padding(top = 12.dp).testTag("stakes-you"),
                    )
                }
                scenario?.players?.let { players ->
                    Column(Modifier.padding(top = 12.dp).testTag("stakes-players")) {
                        players.forEach { p ->
                            val crew = crewOf(p.name)
                            val pts = stringResource(R.string.story_stakes_pts, stakes[p.name]?.contribution ?: p.contribution)
                            Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    if (crew != null) "${p.name} · $crew" else p.name,
                                    style = StoryTextRole.Caption.style(),
                                    modifier = Modifier.weight(1f),
                                )
                                Text(pts, style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}

/** "+3 RP → 12 RP · Silver · Place 2": the viewer's exact RP, Tier and Place under the chosen result. */
@Composable
private fun yourResultLine(mine: PlayerStakeView): String {
    val parts = mutableListOf<String>()
    val delta = formatRpDelta(mine.rpDelta)
    val rankAfter = mine.rankAfter
    parts += if (rankAfter != null) {
        stringResource(R.string.story_stakes_you_rp, delta, rankAfter.toString())
    } else {
        stringResource(R.string.post_game_rank_delta, delta)
    }
    mine.tierAfter?.let { RankTierNames.getOrNull(it) }?.let { parts += it }
    mine.placeAfter?.let { parts += stringResource(R.string.post_game_rank_place, it) }
    return parts.joinToString(" · ")
}

/**
 * Where each Crew would sit in the table under the selected result: one block each, best place first,
 * with the people whose points make up that score named underneath.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CrewTable(data: StakesPreview, chips: List<CrewChip>, membersByCrew: Map<String, List<String>>) {
    if (chips.isEmpty()) return
    Column(Modifier.testTag("stakes-crews")) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.story_stakes_crews_title), style = StoryTextRole.Label.style())
            Text(data.seasonName, style = StoryTextRole.Fine.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
            chips.forEach { c ->
                Column {
                    CrewChipView(c, withPlace = true)
                    val members = membersByCrew[c.crewId].orEmpty()
                    if (members.isNotEmpty()) {
                        Text(
                            members.joinToString(", "),
                            style = StoryTextRole.Fine.style(),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(start = 10.dp, top = 2.dp).widthIn(max = 180.dp).testTag("stakes-counted-${c.crewId}"),
                        )
                    }
                }
            }
        }
    }
}

/** A Crew's pill: its colour (the same everywhere), its score, its place and, if it moved, ▲ or ▼. */
@Composable
fun CrewChipView(chip: CrewChip, withPlace: Boolean, modifier: Modifier = Modifier) {
    val color = Color(crewColorArgb(chip.crewId))
    val pts = stringResource(R.string.story_stakes_pts, Math.round(chip.roundScore).toInt())
    val text = if (withPlace) chip.tableLabel(pts, stringResource(R.string.story_stakes_crew_place, chip.positionAfter)) else chip.label(pts)
    Text(
        text,
        style = StoryTextRole.Fine.style(),
        color = MaterialTheme.colorScheme.onSurface,
        modifier = modifier
            .background(color.copy(alpha = 0.25f), RoundedCornerShape(50))
            .padding(horizontal = 10.dp, vertical = 4.dp)
            .testTag("crew-chip-${chip.crewId}"),
    )
}
