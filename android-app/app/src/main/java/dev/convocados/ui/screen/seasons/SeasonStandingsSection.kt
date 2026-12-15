package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.LeaderboardCrew

/** Player/Crew tabs over the existing Season tables; one population renders without an empty tab. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun SeasonStandingsSection(
    playerTable: SeasonTable,
    showPlayers: Boolean,
    crews: List<LeaderboardCrew>,
    youName: String?,
    selectedTab: Int,
    onTabSelected: (Int) -> Unit,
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
                            // The rounds tooltip web shows on hover, spelled out: v2 counts half rounds.
                            val roundsTitle = stringResource(
                                if (isSeasonV2(ruleVersion)) R.string.season_crew_rounds_title_v2 else R.string.season_crew_rounds_title,
                            )
                            Text(
                                "${crewRoundsLabel(crew, ruleVersion)} ${stringResource(R.string.season_crew_rounds)} · $roundsTitle",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.testTag("season-standings-crew-rounds-${crew.crewId}"),
                            )
                            if (crew.gameScores.isNotEmpty()) {
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    crew.gameScores.forEachIndexed { index, entry ->
                                        val label = stringResource(
                                            when (crewCreditOf(entry)) {
                                                CrewCredit.FULL -> R.string.season_crew_score_full
                                                CrewCredit.HALF -> R.string.season_crew_score_half
                                                CrewCredit.NOT_COUNTED -> R.string.season_crew_score_not_counted
                                            },
                                        )
                                        AssistChip(
                                            onClick = {},
                                            label = { Text("${Math.round(entry.score)} · $label") },
                                            modifier = Modifier.testTag("season-standings-crew-score-${crew.crewId}-$index"),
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
