package dev.convocados.ui.screen.stats

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import dev.convocados.R
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.PlayerProgress
import dev.convocados.data.api.PlayerStats
import dev.convocados.ui.components.StatTile
import dev.convocados.ui.theme.contentMaxWidthDp
import dev.convocados.ui.theme.layoutForWidthDp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class StatsViewModel @Inject constructor(private val api: ConvocadosApi) : ViewModel() {
    private val _stats = MutableStateFlow<PlayerStats?>(null)
    val stats: StateFlow<PlayerStats?> = _stats
    private val _loading = MutableStateFlow(true)
    val loading: StateFlow<Boolean> = _loading
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error

    init { load() }

    fun load() {
        viewModelScope.launch {
            _loading.value = true
            runCatching { api.fetchMyStats() }
                .onSuccess { _stats.value = it; _error.value = null }
                .onFailure { _error.value = it.message }
            _loading.value = false
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StatsScreen(onEventClick: (String) -> Unit, viewModel: StatsViewModel = hiltViewModel()) {
    val stats by viewModel.stats.collectAsState()
    val loading by viewModel.loading.collectAsState()
    val error by viewModel.error.collectAsState()

    StatsContent(
        stats = stats,
        loading = loading,
        error = error,
        onRefresh = viewModel::load,
        onEventClick = onEventClick,
    )
}

/** Stateless stats renderer used by production and deterministic screenshot fixtures. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StatsContent(
    stats: PlayerStats?,
    loading: Boolean,
    error: String?,
    onRefresh: () -> Unit,
    onEventClick: (String) -> Unit,
) {
    var isRefreshing by remember { mutableStateOf(false) }

    LaunchedEffect(loading) {
        if (!loading) isRefreshing = false
    }

    if (loading && stats == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) {
            CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
        }
        return
    }
    if (error != null && stats == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) {
            Text(error, color = MaterialTheme.colorScheme.error)
        }
        return
    }
    val content = stats ?: return
    val layout = layoutForWidthDp(LocalConfiguration.current.screenWidthDp)

    PullToRefreshBox(
        isRefreshing = isRefreshing,
        onRefresh = {
            isRefreshing = true
            onRefresh()
        },
        modifier = Modifier.fillMaxSize(),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .widthIn(max = contentMaxWidthDp(layout).dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 20.dp),
        ) {
            Text(
                stringResource(R.string.overview),
                color = MaterialTheme.colorScheme.primary,
                style = MaterialTheme.typography.labelLarge,
                letterSpacing = 1.sp,
                modifier = Modifier.padding(bottom = 12.dp),
            )
            content.progress?.let { ProgressHero(it, content.summary) }

            SummaryStats(content)

            if (content.events.isNotEmpty()) {
                Spacer(Modifier.height(24.dp))
                Text(
                    stringResource(R.string.per_event),
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelLarge,
                    letterSpacing = 1.sp,
                    modifier = Modifier.padding(bottom = 12.dp),
                )
                content.events.forEach { event ->
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                        shape = MaterialTheme.shapes.medium,
                        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 10.dp)
                            .clickable { onEventClick(event.eventId) },
                    ) {
                        Column(Modifier.padding(16.dp)) {
                            Text(
                                event.eventTitle,
                                color = MaterialTheme.colorScheme.onSurface,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                stringResource(R.string.games_rating, event.gamesPlayed, event.rating),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                modifier = Modifier.padding(top = 8.dp),
                            ) {
                                Text("W${event.wins}", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                                Text("D${event.draws}", color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.labelMedium)
                                Text("L${event.losses}", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelMedium)
                            }
                            event.attendance?.let { attendance ->
                                Text(
                                    stringResource(R.string.attendance_streak, (attendance.attendanceRate * 100).toInt(), attendance.currentStreak),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.padding(top = 8.dp),
                                )
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun SummaryStats(stats: PlayerStats) {
    val summary = stats.summary
    val tiles = listOf(
        stringResource(R.string.games_stat) to summary.totalGames.toString(),
        stringResource(R.string.wins) to summary.totalWins.toString(),
        stringResource(R.string.draws) to summary.totalDraws.toString(),
        stringResource(R.string.losses) to summary.totalLosses.toString(),
        stringResource(R.string.win_rate) to "${(summary.winRate * 100).toInt()}%",
        stringResource(R.string.avg_rating) to summary.avgRating.toString(),
        stringResource(R.string.season_col_goals) to summary.totalGoals.toString(),
        stringResource(R.string.season_col_assists) to summary.totalAssists.toString(),
        stringResource(R.string.mvp_awards) to summary.totalMvpAwards.toString(),
    ) + listOfNotNull(
        stats.progress?.let { stringResource(R.string.longest_streak) to it.longestStreak.toString() },
        stats.progress?.let { stringResource(R.string.best_month_goals) to it.bestMonthGoals.toString() },
    )
    val rows = tiles.chunked(3)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        rows.forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                row.forEach { (label, value) ->
                    StatTile(label = label, value = value, modifier = Modifier.weight(1f))
                }
                repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
private fun ProgressHero(progress: PlayerProgress, summary: dev.convocados.data.api.StatsSummary) {
    val season = progress.season
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
        shape = MaterialTheme.shapes.large,
        modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (season != null) {
                Text(
                    "${season.rp} ${stringResource(R.string.rank_points)} · ${season.eventTitle}",
                    style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
                season.tierName?.let { tier ->
                    Text(tier, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.ExtraBold,
                        color = MaterialTheme.colorScheme.primary)
                }
                LinearProgressIndicator(
                    progress = { season.pct / 100f },
                    modifier = Modifier.fillMaxWidth(),
                )
                season.nextTierName?.let { next ->
                    season.toNextRp?.let { Text(stringResource(R.string.milestone_tier, it, next),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
                if (season.chaseName != null && season.chaseGap != null) {
                    Text(stringResource(R.string.chase_rp, season.chaseGap, season.chaseName),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    Text(stringResource(R.string.leading_crew),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else {
                Text(
                    stringResource(R.string.avg_rating) + " " + summary.avgRating.toString(),
                    style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
            }
            if (progress.streak > 0) {
                Text("🔥 " + stringResource(R.string.progress_streak, progress.streak),
                    style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onPrimaryContainer)
            }
            if (progress.form.isNotEmpty()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(stringResource(R.string.progress_form), style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    progress.form.forEach { r ->
                        val bg = when (r) {
                            "W" -> MaterialTheme.colorScheme.primary
                            "D" -> MaterialTheme.colorScheme.outline
                            else -> MaterialTheme.colorScheme.error
                        }
                        Box(
                            Modifier.size(24.dp).clip(androidx.compose.foundation.shape.CircleShape).background(bg),
                            contentAlignment = Alignment.Center,
                        ) { Text(formLetter(r), color = MaterialTheme.colorScheme.onPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold) }
                    }
                    Text(stringResource(R.string.progress_form_wins, progress.formWins, progress.form.size),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }

    progress.milestone?.let { m ->
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
            shape = MaterialTheme.shapes.medium,
            modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp),
        ) {
            Text(
                stringResource(R.string.next_up) + ": " + milestoneText(m, summary.totalGoals),
                style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier.padding(14.dp),
            )
        }
    }
    QuestAndBadges(progress)
}

@Composable
private fun milestoneText(m: dev.convocados.data.api.PlayerMilestone, totalGoals: Int): String =
    when (m.kind) {
        "tier" -> stringResource(R.string.milestone_tier, m.toNextRp ?: 0, m.nextTierName ?: "")
        "games50" -> stringResource(R.string.milestone_games50, m.remaining)
        "mvp5" -> stringResource(R.string.milestone_mvp5, m.remaining)
        else -> stringResource(R.string.milestone_goals5, m.remaining, totalGoals + m.remaining)
    }

@Composable
private fun QuestAndBadges(progress: PlayerProgress) {
    val quest = progress.quest ?: return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(bottom = 16.dp)) {
        Text(stringResource(R.string.quest_title), style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
        quest.play?.let { line ->
            QuestRow(stringResource(R.string.quest_play, line.target), line.value, line.target)
        }
        quest.score?.let { line ->
            QuestRow(stringResource(R.string.quest_score), line.value, line.target)
        }
        quest.vote?.let { line ->
            QuestRow(stringResource(R.string.quest_vote), line.value, line.target)
        }
        Spacer(Modifier.height(8.dp))
        Text(stringResource(R.string.badges_title), style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
        progress.badges.chunked(4).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                row.forEach { badge ->
                    Column(
                        Modifier.weight(1f),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(badgeEmoji(badge.id), fontSize = 22.sp,
                            color = if (badge.earned) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.outline)
                        Text(stringResource(badgeLabelRes(badge.id)), style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold, maxLines = 2,
                            color = if (badge.earned) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.outline)
                        Text(
                            if (badge.earned) stringResource(R.string.badge_earned) else "${badge.value}/${badge.target}",
                            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
private fun QuestRow(label: String, value: Int, target: Int) {
    Row(
        Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium)
        AssistChip(
            onClick = {},
            label = { Text(if (value >= target) "✓ $value/$target" else "$value/$target") },
            enabled = value >= target,
        )
    }
}

@Composable
private fun formLetter(r: String): String = stringResource(
    when (r) {
        "W" -> R.string.form_w
        "D" -> R.string.form_d
        else -> R.string.form_l
    },
)

private fun badgeEmoji(id: String): String = when (id) {
    "firstWin" -> "🏅"
    "tenGames" -> "🎽"
    "everPresent" -> "🛡️"
    "firstMvp" -> "⭐"
    "hatTrick" -> "🎩"
    "fiveMvps" -> "🌟"
    "fiftyGames" -> "💪"
    "crew20" -> "🤝"
    else -> "⭐"
}

private fun badgeLabelRes(id: String): Int = when (id) {
    "firstWin" -> R.string.badge_first_win
    "tenGames" -> R.string.badge_ten_games
    "everPresent" -> R.string.badge_ever_present
    "firstMvp" -> R.string.badge_first_mvp
    "hatTrick" -> R.string.badge_hat_trick
    "fiveMvps" -> R.string.badge_five_mvps
    "fiftyGames" -> R.string.badge_fifty_games
    "crew20" -> R.string.badge_crew20
    else -> R.string.badge_first_mvp
}

@Composable
fun StatBox(label: String, value: String, modifier: Modifier = Modifier) {
    StatTile(label = label, value = value, modifier = modifier)
}
