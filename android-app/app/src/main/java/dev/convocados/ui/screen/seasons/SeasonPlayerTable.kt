package dev.convocados.ui.screen.seasons

import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.PlayerGameResult
import dev.convocados.ui.screen.rankings.RankTierColors
import dev.convocados.ui.screen.rankings.RankTierNames

private val PLACE_W = 28.dp
private val PLAYER_W = 120.dp
private val NUMBER_W = 36.dp
private val MVP_W = 44.dp
private val RP_W = 44.dp
private val ROW_MIN_H = 48.dp
private val HEADER_H = 48.dp

/** The digits of every cell line up whatever their values (tabular figures), so a column reads as a column. */
private val TabularFigures = TextStyle(fontFeatureSettings = "tnum")

/** A scrolling stat column of the grid: what its header sorts by, how it reads, how wide it is, what a row prints. */
private data class StatColumn(val key: SeasonSortKey, @StringRes val abbr: Int, val width: Dp, val value: (SeasonTableRow) -> String)

private val PlayedColumn = StatColumn(SeasonSortKey.Played, R.string.season_abbr_played, NUMBER_W) { "${it.played}" }

private val DetailColumns = listOf(
    PlayedColumn,
    StatColumn(SeasonSortKey.Wins, R.string.season_abbr_wins, NUMBER_W) { "${it.wins}" },
    StatColumn(SeasonSortKey.Draws, R.string.season_abbr_draws, NUMBER_W) { "${it.draws}" },
    StatColumn(SeasonSortKey.Losses, R.string.season_abbr_losses, NUMBER_W) { "${it.losses}" },
    StatColumn(SeasonSortKey.GoalsFor, R.string.season_abbr_goals_for, NUMBER_W) { "${it.goalsFor}" },
    StatColumn(SeasonSortKey.GoalsAgainst, R.string.season_abbr_goals_against, NUMBER_W) { "${it.goalsAgainst}" },
    StatColumn(SeasonSortKey.GoalDifference, R.string.season_abbr_goal_difference, NUMBER_W) { signed(it.goalDifference) },
)

private val ReadingColumns = listOf(
    StatColumn(SeasonSortKey.Goals, R.string.season_abbr_goals, NUMBER_W) { "${it.goals}" },
    StatColumn(SeasonSortKey.Assists, R.string.season_abbr_assists, NUMBER_W) { "${it.assists}" },
    StatColumn(SeasonSortKey.Mvp, R.string.season_col_mvp, MVP_W) { "${it.mvp}" },
)

/**
 * The Season player table (ADR 0058), shared by the Rankings season card and the Season page: a FotMob-style grid.
 * Every row carries its shared Place, the player with their Tier chip under the name, then every stat column (P, W,
 * D, L, team goals for / against / difference, and own goals / assists / MVP once somebody has any) and RP last.
 * Place + player are pinned on the left and RP on the right; the stat columns in between scroll together, driven by
 * ONE scroll state shared by the header and every row, so the columns never drift apart. A tap on a row opens the
 * progress to the next Tier, why the row sits where it does and the player's per-game results.
 *
 * The caption always says how the table is ranked; the column headers re-order the rows for reading but never touch
 * the Place column, which stays official (the `#` header brings the official order back). Players with no Crew
 * follow in their own section: when sectioned, the caption says so and headers show no sort arrow, because the
 * order then holds only within each section. When the server hides
 * competitive data ([SeasonTable.showDetails] false) only Place, player with Tier, P and RP remain, with no sort
 * headers and no expander.
 */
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
    // One scroll state for the header and every row: the middle section scrolls in lockstep.
    val statScroll = rememberScrollState()

    val sort = sortKey?.let { key -> runCatching { SeasonSort(SeasonSortKey.valueOf(key), sortDescending) }.getOrNull() }
    val shown = sectionedRows(sortRows(table.rows, sort))
    val sectioned = hasUncrewedSection(shown)
    val columns = when {
        !table.showDetails -> listOf(PlayedColumn)
        hasReadingStats(table.rows) -> DetailColumns + ReadingColumns
        else -> DetailColumns
    }
    val resetSort = { sortKey = null; sortDescending = true }

    Column(modifier.fillMaxWidth().testTag("season-table")) {
        if (sort == null) {
            Text(
                stringResource(if (sectioned) R.string.season_table_sectioned_caption else R.string.season_table_caption_ranked),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("season-caption"),
            )
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(if (sectioned) R.string.season_table_sectioned_sorted else R.string.season_table_caption_sorted, sortLabel(sort.key)),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).testTag("season-caption"),
                )
                TextButton(onClick = resetSort, modifier = Modifier.testTag("season-sort-reset")) {
                    Text(stringResource(R.string.season_table_reset))
                }
            }
        }

        TextButton(onClick = { rulesOpen = !rulesOpen }, modifier = Modifier.testTag("season-rules-toggle")) {
            Text(stringResource(R.string.season_rules_toggle), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
        }
        if (rulesOpen) SeasonRules(table.edges, sectioned)

        SeasonGridHeader(
            columns = columns,
            sort = sort,
            sectioned = sectioned,
            sortable = table.showDetails,
            scroll = statScroll,
            onSort = { key ->
                val next = toggleSort(sort, key)
                sortKey = next.key.name
                sortDescending = next.descending
            },
            onResetOrder = resetSort,
        )
        HorizontalDivider()
        shown.forEachIndexed { shownIndex, row ->
            if (sectioned && row.crewName.isNullOrBlank() && shown.getOrNull(shownIndex - 1)?.crewName?.isNullOrBlank() == false) {
                Text(
                    stringResource(R.string.season_uncrewed_section),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(top = 12.dp, bottom = 4.dp).testTag("season-uncrewed-heading"),
                )
            }
            val index = table.rows.indexOf(row)
            val isOpen = table.showDetails && expandedName == row.name
            SeasonTableRowView(
                row = row,
                columns = columns,
                scroll = statScroll,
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
        SeasonSortKey.Name -> R.string.season_col_player
        SeasonSortKey.Rp -> R.string.season_col_rp
        SeasonSortKey.Played -> R.string.season_col_played
        SeasonSortKey.Wins -> R.string.season_col_wins
        SeasonSortKey.Draws -> R.string.season_col_draws
        SeasonSortKey.Losses -> R.string.season_col_losses
        SeasonSortKey.GoalsFor -> R.string.season_col_team_goals_for
        SeasonSortKey.GoalsAgainst -> R.string.season_col_team_goals_against
        SeasonSortKey.GoalDifference -> R.string.season_col_team_goal_difference
        SeasonSortKey.Goals -> R.string.season_col_goals
        SeasonSortKey.Assists -> R.string.season_col_assists
        SeasonSortKey.Mvp -> R.string.season_col_mvp
    },
)

/**
 * The shape both the header and a row share: pinned left (Place + player), a middle that scrolls on the ONE shared
 * [scroll] state, and RP pinned right.
 */
@Composable
private fun GridLine(
    scroll: ScrollState,
    modifier: Modifier = Modifier,
    left: @Composable RowScope.() -> Unit,
    middle: @Composable RowScope.() -> Unit,
    right: @Composable BoxScope.() -> Unit,
) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.width(PLACE_W + PLAYER_W), verticalAlignment = Alignment.CenterVertically, content = left)
        Row(Modifier.weight(1f).horizontalScroll(scroll), verticalAlignment = Alignment.CenterVertically, content = middle)
        Box(Modifier.width(RP_W), contentAlignment = Alignment.Center, content = right)
    }
}

@Composable
private fun sortByText(key: SeasonSortKey): String = stringResource(R.string.season_table_sort_by, sortLabel(key))

@Composable
private fun SeasonGridHeader(
    columns: List<StatColumn>,
    sort: SeasonSort?,
    sectioned: Boolean,
    sortable: Boolean,
    scroll: ScrollState,
    onSort: (SeasonSortKey) -> Unit,
    onResetOrder: () -> Unit,
) {
    // Sectioned, the order is not globally monotonic, so no header shows a sort arrow.
    val shownSort = if (sectioned) null else sort
    GridLine(
        scroll = scroll,
        modifier = Modifier.height(HEADER_H),
        left = {
            HeaderCell(
                text = "#", width = PLACE_W, align = TextAlign.Start, tag = "place", active = null,
                description = if (sortable) stringResource(R.string.season_table_sort_by, stringResource(R.string.season_col_place)) else null,
                onClick = onResetOrder,
            )
            HeaderCell(
                text = stringResource(R.string.season_col_player), width = PLAYER_W, align = TextAlign.Start, tag = SeasonSortKey.Name.name,
                active = shownSort?.takeIf { it.key == SeasonSortKey.Name },
                description = if (sortable) sortByText(SeasonSortKey.Name) else null,
                onClick = { onSort(SeasonSortKey.Name) },
            )
        },
        middle = {
            columns.forEach { column ->
                HeaderCell(
                    text = stringResource(column.abbr), width = column.width, align = TextAlign.Center, tag = column.key.name,
                    active = shownSort?.takeIf { it.key == column.key },
                    description = if (sortable) sortByText(column.key) else null,
                    onClick = { onSort(column.key) },
                )
            }
        },
        right = {
            HeaderCell(
                text = stringResource(R.string.season_col_rp), width = RP_W, align = TextAlign.Center, tag = SeasonSortKey.Rp.name,
                active = shownSort?.takeIf { it.key == SeasonSortKey.Rp },
                description = if (sortable) sortByText(SeasonSortKey.Rp) else null,
                onClick = { onSort(SeasonSortKey.Rp) },
            )
        },
    )
}

/** One header cell: a sort button (role Button, "Sort by X", ↓/↑ on the active one), or plain text when [description] is null. */
@Composable
private fun HeaderCell(
    text: String,
    width: Dp,
    align: TextAlign,
    tag: String,
    active: SeasonSort?,
    description: String?,
    onClick: () -> Unit,
) {
    val label = text + if (active == null) "" else if (active.descending) " ↓" else " ↑"
    val press = if (description == null) Modifier else Modifier
        .clickable(role = Role.Button, onClick = onClick)
        .semantics { contentDescription = description }
        .testTag("season-sort-$tag")
    Box(
        Modifier.width(width).fillMaxHeight().then(press),
        contentAlignment = if (align == TextAlign.Start) Alignment.CenterStart else Alignment.Center,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelSmall.merge(TabularFigures),
            fontWeight = FontWeight.SemiBold,
            color = if (active != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = align,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.testTag("season-header-$tag"),
        )
    }
}

/** 3 / 1 / 0, the Tier cut-offs from the Season's own edges, and the shared Place. */
@Composable
private fun SeasonRules(edges: List<Double>, sectioned: Boolean) {
    Column(Modifier.padding(bottom = 8.dp).testTag("season-rules"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(stringResource(R.string.season_rules_points), style = MaterialTheme.typography.bodySmall)
        if (edges.isNotEmpty()) {
            val cutoffs = tierCutoffs(edges).joinToString(" · ") { (tier, rp) -> "${RankTierNames.getOrElse(tier) { "" }} $rp" }
            Text(stringResource(R.string.season_rules_tiers, cutoffs), style = MaterialTheme.typography.bodySmall)
        }
        Text(stringResource(if (sectioned) R.string.season_table_sectioned_caption else R.string.season_table_caption_ranked), style = MaterialTheme.typography.bodySmall)
        Text(stringResource(R.string.season_rules_shared_place), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun SeasonTableRowView(
    row: SeasonTableRow,
    columns: List<StatColumn>,
    scroll: ScrollState,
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
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            // Only the grid line toggles the row, so reading or scrolling the per-game list never collapses it.
            GridLine(
                scroll = scroll,
                modifier = Modifier
                    .heightIn(min = ROW_MIN_H)
                    .then(if (showDetails) Modifier.clickable(onClickLabel = actionLabel, role = Role.Button, onClick = onToggle) else Modifier)
                    .padding(vertical = 4.dp)
                    .testTag("season-row-${row.name}"),
                left = {
                    Text(
                        if (row.place > 0) "${row.place}" else "–",
                        color = MaterialTheme.colorScheme.outline,
                        style = MaterialTheme.typography.bodyMedium.merge(TabularFigures),
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.width(PLACE_W).padding(start = 4.dp).testTag("season-place-${row.name}"),
                    )
                    Column(Modifier.width(PLAYER_W).padding(end = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            // aapt trims the leading space of the resource, so the gap is put back here.
                            row.name + if (isYou) " " + stringResource(R.string.you_suffix).trim() else "",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (isYou) FontWeight.Bold else FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.testTag("season-name-${row.name}"),
                        )
                        row.tier?.let { tier ->
                            TierChip(RankTierNames.getOrElse(tier) { "" }, tierColor, Modifier.testTag("season-tier-${row.name}"))
                        }
                    }
                },
                middle = {
                    columns.forEach { column ->
                        Text(
                            column.value(row),
                            style = MaterialTheme.typography.bodyMedium.merge(TabularFigures),
                            textAlign = TextAlign.Center,
                            maxLines = 1,
                            modifier = Modifier.width(column.width).testTag("season-cell-${row.name}-${column.key.name}"),
                        )
                    }
                },
                right = {
                    Text(
                        "${row.rp}",
                        color = tierColor,
                        style = MaterialTheme.typography.titleSmall.merge(TabularFigures),
                        fontWeight = FontWeight.ExtraBold,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.testTag("season-rp-${row.name}"),
                    )
                },
            )
            if (expanded) SeasonRowDetails(row, edges, tierColor, decidedBy)
        }
    }
}

@Composable
private fun TierChip(name: String, color: Color, textModifier: Modifier = Modifier) {
    Surface(
        shape = RoundedCornerShape(50),
        color = color.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.4f)),
    ) {
        Text(name, color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, maxLines = 1, modifier = textModifier.padding(horizontal = 6.dp))
    }
}

@Composable
private fun SeasonRowDetails(row: SeasonTableRow, edges: List<Double>, tierColor: Color, decidedBy: DecidedBy?) {
    Column(Modifier.padding(start = PLACE_W, end = 8.dp, top = 4.dp, bottom = 8.dp).testTag("season-details-${row.name}"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // The grid above already shows every number; the panel adds what it cannot: progress, the why and the games.
        row.tier?.let { tier ->
            val progress = tierProgress(row.rp, tier, edges)
            Column {
                LinearProgressIndicator(
                    progress = { progress?.fraction ?: 1f },
                    color = tierColor,
                    trackColor = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.fillMaxWidth().height(5.dp),
                )
                Text(
                    if (progress != null) stringResource(R.string.post_game_rank_to_next, "${progress.toNext}", RankTierNames.getOrElse(progress.nextTier) { "" })
                    else stringResource(R.string.season_rank_top_tier),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 2.dp).testTag("season-progress-${row.name}"),
                )
            }
        }
        decidedBy?.let {
            Text(
                stringResource(decidedByText(it)),
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.testTag("season-decided-by-${row.name}"),
            )
        }
        Text(stringResource(R.string.season_table_team_goals_note), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(stringResource(R.string.season_table_games_title), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
        if (row.games.isEmpty()) {
            Text(stringResource(R.string.season_table_no_games), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            row.games.forEach { game -> GameLine(game) }
        }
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
    val description = "${formatGameDate(game.dateTime, locale)}, $side, ${game.ownScore}–${game.opponentScore}, $resultLetter"
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = description }.testTag("season-game-${game.gameId}")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "${formatGameDate(game.dateTime, locale)} · $side · ${game.ownScore}–${game.opponentScore}",
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f),
            )
            // The per-game history shows the result only: the RP a game paid belonged to the old scoring and is gone.
            Text(resultLetter, color = resultColor, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 8.dp))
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
