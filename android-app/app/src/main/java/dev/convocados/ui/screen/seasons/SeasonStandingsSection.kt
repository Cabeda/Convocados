package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.LeaderboardCrew
import dev.convocados.data.api.LeaderboardCrewScore

/** Player/Crew tabs over the existing Season tables; one population renders without an empty tab. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SeasonStandingsSection(
    playerTable: SeasonTable,
    showPlayers: Boolean,
    crews: List<LeaderboardCrew>,
    youName: String?,
    selectedTab: Int,
    onTabSelected: (Int) -> Unit,
    /** From the leaderboard payload; absent or v1 keeps the counted/represented wording. */
    ruleVersion: String? = null,
    modifier: Modifier = Modifier,
) {
    val showCrews = crews.isNotEmpty()
    if (!showPlayers && !showCrews) return
    val bothTabs = showPlayers && showCrews
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(R.string.season_standings), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        if (bothTabs) {
            PrimaryTabRow(selectedTabIndex = if (selectedTab == 1) 1 else 0) {
                Tab(
                    selected = selectedTab == 0,
                    onClick = { onTabSelected(0) },
                    text = { Text(stringResource(R.string.season_standings_players)) },
                    modifier = Modifier.testTag("season-standings-tab-players"),
                )
                Tab(
                    selected = selectedTab == 1,
                    onClick = { onTabSelected(1) },
                    text = { Text(stringResource(R.string.season_standings_crews)) },
                    modifier = Modifier.testTag("season-standings-tab-crews"),
                )
            }
        }
        if (showPlayers && (!bothTabs || selectedTab == 0)) {
            Card(Modifier.fillMaxWidth().testTag("season-standings-player")) {
                SeasonPlayerTable(playerTable, youName, Modifier.padding(12.dp))
            }
        }
        if (showCrews && (!bothTabs || selectedTab == 1)) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                crews.forEach { crew ->
                    Card(Modifier.fillMaxWidth().testTag("season-standings-crew-${crew.crewId}")) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("${crew.rank}", color = MaterialTheme.colorScheme.outline, fontWeight = FontWeight.Bold, modifier = Modifier.width(24.dp))
                                Text(crew.name, modifier = Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                                Text(String.format("%.2f", crew.points), fontWeight = FontWeight.ExtraBold, color = MaterialTheme.colorScheme.primary)
                            }
                            val rounds = crewRoundsLabel(
                                crew.roundsCounted,
                                crew.roundsRepresented,
                                crew.gameScores,
                                ruleVersion,
                            )
                            val roundsTooltip = stringResource(roundsTooltipRes(ruleVersion))
                            TooltipBox(
                                state = rememberTooltipState(),
                                tooltip = { PlainTooltip { Text(roundsTooltip) } },
                                positionProvider = TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above),
                            ) {
                                Text(
                                    stringResource(R.string.crew_rounds_value, rounds),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier
                                        .testTag("crew-rounds-${crew.crewId}")
                                        .semantics { contentDescription = roundsTooltip },
                                )
                            }
                            if (crew.gameScores.isNotEmpty()) {
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    modifier = Modifier.testTag("crew-game-scores-${crew.crewId}"),
                                ) {
                                    crew.gameScores.forEachIndexed { index, score ->
                                        AssistChip(
                                            onClick = {},
                                            enabled = false,
                                            label = { Text(crewCreditLabel(score), style = MaterialTheme.typography.labelSmall) },
                                            modifier = Modifier.testTag("crew-game-${crew.crewId}-$index"),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Rounds tooltip per rule: v3 explains the scaled window, v2 the pilot six+two, v1 the fraction. */
private fun roundsTooltipRes(ruleVersion: String?): Int = when (ruleVersion) {
    SEASON_RULE_V3 -> R.string.crew_rounds_title_v3
    SEASON_RULE_V2 -> R.string.crew_rounds_title_v2
    else -> R.string.crew_rounds_title
}

/** Full / Half / Not counted from the server's credit, with the legacy counted flag as fallback. */
@Composable
private fun crewCreditLabel(score: LeaderboardCrewScore): String {
    val credit = crewRoundCredit(score)
    return stringResource(
        when {
            credit >= 1.0 -> R.string.crew_score_full
            credit > 0.0 -> R.string.crew_score_half
            else -> R.string.crew_score_not_counted
        },
    )
}
