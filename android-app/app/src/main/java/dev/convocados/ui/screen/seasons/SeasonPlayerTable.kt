package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.PlayerGameResult
import dev.convocados.ui.screen.rankings.RankTierColors
import dev.convocados.ui.screen.rankings.RankTierNames

/**
 * The Season player table (ADR 0058), shared by the Rankings season card and the Season page. Every row carries its
 * shared Place, Tier chip, RP, games played, W-D-L and team goal difference, with progress to the next Tier; a tap
 * opens every stat, the player's per-game results and why the row sits where it does. The caption always says how the
 * table is ranked; the sort chips re-order the rows for reading but never touch the Place column, which stays official.
 * When the server hides competitive data ([SeasonTable.showDetails] false) only Place, Tier and RP remain.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SeasonPlayerTable(
    table: SeasonTable,
    youName: String?,
    modifier: Modifier = Modifier,
) {
    var sortKey by rememberSaveable { mutableStateOf<String?>(null) }
    var sortDescending by rememberSaveable { mutableStateOf(true) }
    var expandedName by rememberSaveable { mutableStateOf<String?>(null) }
    var rulesOpen by rememberSaveable { mutableStateOf(false) }

    val sort = sortKey?.let { key -> runCatching { SeasonSort(SeasonSortKey.valueOf(key), sortDescending) }.getOrNull() }
    val shown = sortRows(table.rows, sort)

    Column(modifier.fillMaxWidth().testTag("season-table")) {
        if (sort == null) {
            Text(
                stringResource(R.string.season_table_caption_ranked),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("season-caption"),
            )
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.season_table_caption_sorted, sortLabel(sort.key)),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).testTag("season-caption"),
                )
                TextButton(onClick = { sortKey = null; sortDescending = true }, modifier = Modifier.testTag("season-sort-reset")) {
                    Text(stringResource(R.string.season_table_reset))
                }
            }
        }

        TextButton(onClick = { rulesOpen = !rulesOpen }, modifier = Modifier.testTag("season-rules-toggle")) {
            Text(stringResource(R.string.season_rules_toggle), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
        }
        if (rulesOpen) SeasonRules(table.edges)

        if (table.showDetails) {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SeasonSortKey.entries.forEach { key ->
                    FilterChip(
                        selected = sort?.key == key,
                        onClick = {
                            val next = toggleSort(sort, key)
                            sortKey = next.key.name
                            sortDescending = next.descending
                        },
                        label = {
                            val active = sort?.takeIf { it.key == key }
                            Text(sortLabel(key) + if (active == null) "" else if (active.descending) " ↓" else " ↑")
                        },
                        modifier = Modifier.testTag("season-sort-${key.name}"),
                    )
                }
            }
        }

        Spacer(Modifier.height(4.dp))
        shown.forEach { row ->
            val index = table.rows.indexOf(row)
            val isOpen = table.showDetails && expandedName == row.name
            SeasonTableRowView(
                row = row,
                edges = table.edges,
                isYou = youName != null && row.name == youName,
                showDetails = table.showDetails,
                expanded = isOpen,
                decidedBy = decidedByFor(table.rows, index),
                onToggle = { expandedName = if (isOpen) null else row.name },
            )
        }
    }
}

@Composable
private fun sortLabel(key: SeasonSortKey): String = stringResource(
    when (key) {
        SeasonSortKey.Name -> R.string.season_col_name
        SeasonSortKey.Rp -> R.string.season_col_rp
        SeasonSortKey.Played -> R.string.season_col_played
        SeasonSortKey.Wins -> R.string.season_col_wins
        SeasonSortKey.GoalDifference -> R.string.season_col_team_goal_difference
        SeasonSortKey.Goals -> R.string.season_col_goals
        SeasonSortKey.Assists -> R.string.season_col_assists
        SeasonSortKey.Mvp -> R.string.season_col_mvp
    },
)

/** 3 / 1 / 0, the Tier cut-offs from the Season's own edges, and the shared Place. */
@Composable
private fun SeasonRules(edges: List<Double>) {
    Column(Modifier.padding(bottom = 8.dp).testTag("season-rules"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(stringResource(R.string.season_rules_points), style = MaterialTheme.typography.bodySmall)
        if (edges.isNotEmpty()) {
            val cutoffs = tierCutoffs(edges).joinToString(" · ") { (tier, rp) -> "${RankTierNames.getOrElse(tier) { "" }} $rp" }
            Text(stringResource(R.string.season_rules_tiers, cutoffs), style = MaterialTheme.typography.bodySmall)
        }
        Text(stringResource(R.string.season_table_caption_ranked), style = MaterialTheme.typography.bodySmall)
        Text(stringResource(R.string.season_rules_shared_place), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SeasonTableRowView(
    row: SeasonTableRow,
    edges: List<Double>,
    isYou: Boolean,
    showDetails: Boolean,
    expanded: Boolean,
    decidedBy: DecidedBy?,
    onToggle: () -> Unit,
) {
    val tierColor = row.tier?.let { RankTierColors.getOrElse(it) { MaterialTheme.colorScheme.primary } } ?: MaterialTheme.colorScheme.primary
    val actionLabel = stringResource(if (expanded) R.string.season_table_collapse else R.string.season_table_expand, row.name)
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = if (isYou) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else Color.Transparent,
        modifier = Modifier.fillMaxWidth().testTag("season-row-${row.name}"),
    ) {
        Column(Modifier.padding(vertical = 6.dp, horizontal = 4.dp)) {
            // Only the header toggles the row, so reading or scrolling the per-game list never collapses it.
            Column(
                Modifier.then(if (showDetails) Modifier.clickable(onClickLabel = actionLabel, role = Role.Button, onClick = onToggle) else Modifier),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (row.place > 0) "${row.place}" else "–",
                        color = MaterialTheme.colorScheme.outline,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.width(28.dp).testTag("season-place-${row.name}"),
                    )
                    Column(Modifier.weight(1f).padding(end = 8.dp)) {
                        Text(
                            row.name + if (isYou) stringResource(R.string.you_suffix) else "",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (isYou) FontWeight.Bold else FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        if (showDetails) {
                            Text(
                                stringResource(R.string.season_table_record, row.played, row.wins, row.draws, row.losses) +
                                    " · " + stringResource(R.string.season_table_team_gd, signed(row.goalDifference)),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    row.tier?.let { tier ->
                        TierChip(RankTierNames.getOrElse(tier) { "" }, tierColor)
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(
                        "${row.rp}",
                        color = tierColor,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.testTag("season-rp-${row.name}"),
                    )
                }
                row.tier?.let { tier ->
                    val progress = tierProgress(row.rp, tier, edges)
                    LinearProgressIndicator(
                        progress = { progress?.fraction ?: 1f },
                        color = tierColor,
                        trackColor = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier.fillMaxWidth().padding(top = 4.dp).height(5.dp),
                    )
                    Text(
                        if (progress != null) stringResource(R.string.post_game_rank_to_next, "${progress.toNext}", RankTierNames.getOrElse(progress.nextTier) { "" })
                        else stringResource(R.string.season_rank_top_tier),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
            }
            if (expanded) SeasonRowDetails(row, decidedBy)
        }
    }
}

@Composable
private fun TierChip(name: String, color: Color) {
    Surface(
        shape = RoundedCornerShape(50),
        color = color.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.4f)),
    ) {
        Text(name, color = color, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SeasonRowDetails(row: SeasonTableRow, decidedBy: DecidedBy?) {
    Column(Modifier.padding(start = 28.dp, top = 8.dp).testTag("season-details-${row.name}"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Stat(R.string.season_col_rp, "${row.rp}")
            Stat(R.string.season_col_played, "${row.played}")
            Stat(R.string.season_col_wins, "${row.wins}")
            Stat(R.string.season_col_draws, "${row.draws}")
            Stat(R.string.season_col_losses, "${row.losses}")
            Stat(R.string.season_col_team_goals_for, "${row.goalsFor}")
            Stat(R.string.season_col_team_goals_against, "${row.goalsAgainst}")
            Stat(R.string.season_col_team_goal_difference, signed(row.goalDifference))
            Stat(R.string.season_col_goals, "${row.goals}")
            Stat(R.string.season_col_assists, "${row.assists}")
            Stat(R.string.season_col_mvp, "${row.mvp}")
        }
        Text(stringResource(R.string.season_table_team_goals_note), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        decidedBy?.let {
            Text(
                stringResource(decidedByText(it)),
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.testTag("season-decided-by-${row.name}"),
            )
        }
        Text(stringResource(R.string.season_table_games_title), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
        if (row.games.isEmpty()) {
            Text(stringResource(R.string.season_table_no_games), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            row.games.forEach { game -> GameLine(game) }
        }
    }
}

@Composable
private fun Stat(label: Int, value: String) {
    Column {
        Text(value, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.ExtraBold)
        Text(stringResource(label), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun GameLine(game: PlayerGameResult) {
    val locale = LocalConfiguration.current.locales[0]
    val side = stringResource(if (game.side == 2) R.string.season_game_side_two else R.string.season_game_side_one)
    val resultColor = when (game.result) {
        "W" -> MaterialTheme.colorScheme.primary
        "L" -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.outline
    }
    val resultLetter = stringResource(
        when (game.result) {
            "W" -> R.string.season_result_win
            "L" -> R.string.season_result_loss
            else -> R.string.season_result_draw
        },
    )
    val own = buildList {
        if (game.goals > 0) add(stringResource(R.string.season_col_goals) + " ${game.goals}")
        if (game.assists > 0) add(stringResource(R.string.season_col_assists) + " ${game.assists}")
        if (game.mvp) add(stringResource(R.string.season_col_mvp))
    }
    val description = "${formatGameDate(game.dateTime, locale)}, $side, ${game.ownScore}–${game.opponentScore}, $resultLetter, " +
        stringResource(R.string.post_game_rank_delta, formatRpDelta(game.rp))
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = description }.testTag("season-game-${game.gameId}")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "${formatGameDate(game.dateTime, locale)} · $side · ${game.ownScore}–${game.opponentScore}",
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f),
            )
            Text(resultLetter, color = resultColor, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp))
            Text(
                stringResource(R.string.post_game_rank_delta, formatRpDelta(game.rp)),
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.ExtraBold,
                color = MaterialTheme.colorScheme.primary,
            )
        }
        if (own.isNotEmpty()) {
            Text(own.joinToString(" · "), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private fun decidedByText(by: DecidedBy): Int = when (by) {
    DecidedBy.Rp -> R.string.season_decided_rp
    DecidedBy.Games -> R.string.season_decided_games
    DecidedBy.GoalDifference -> R.string.season_decided_goal_difference
    DecidedBy.GoalsFor -> R.string.season_decided_goals_for
    DecidedBy.Wins -> R.string.season_decided_wins
    DecidedBy.Level -> R.string.season_decided_level
}

private fun signed(n: Int): String = if (n > 0) "+$n" else "$n"
