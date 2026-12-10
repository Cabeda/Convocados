package dev.convocados.wear.ui.screen.teams

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text
import dev.convocados.wear.R
import dev.convocados.wear.data.api.StakesCrew
import dev.convocados.wear.data.api.StakesPreview
import dev.convocados.wear.ui.MIN_TOUCH_TARGET
import dev.convocados.wear.ui.roundListInset

@Composable
fun StakesSection(
    data: StakesPreview,
    scenarioIndex: Int,
    teamNames: Pair<String, String>,
    onScenario: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val scenario = data.scenarioAt(scenarioIndex)
    val mine = viewerStake(data, scenario)
    Column(modifier.fillMaxWidth().padding(top = 8.dp).testTag("stakes-section")) {
        Text(stringResource(R.string.stakes_title), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.fillMaxWidth().roundListInset())
        Text(data.seasonName, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.fillMaxWidth().roundListInset(), maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!data.roundAvailable) {
            Text(stringResource(R.string.stakes_no_round, data.roundsCounted), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.fillMaxWidth().roundListInset().padding(vertical = 4.dp).testTag("stakes-no-round"))
            return@Column
        }
        if (scenario == null) return@Column
        val outcome = when (scenario.outcome) {
            "teamOne" -> stringResource(R.string.stakes_outcome_one, teamNames.first)
            "teamTwo" -> stringResource(R.string.stakes_outcome_two, teamNames.second)
            else -> stringResource(R.string.stakes_outcome_draw)
        }
        Button(
            onClick = { onScenario((scenarioIndex + 1) % data.scenarios.size) },
            modifier = Modifier.fillMaxWidth().roundListInset().padding(top = 4.dp).heightIn(min = MIN_TOUCH_TARGET).testTag("stakes-outcome-next"),
        ) { Text(outcome, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        scenario.crews.sortedBy { it.positionAfter }.forEach { CrewRow(it, countedMembers(scenario, it.name)) }
        if (mine != null && data.rankEnabled) {
            val delta = (if (mine.rpDelta > 0) "+" else "") + mine.rpDelta
            Text(
                stringResource(R.string.stakes_you_rank, delta, mine.contribution),
                style = MaterialTheme.typography.labelSmall,
                modifier = Modifier.fillMaxWidth().roundListInset().padding(top = 4.dp).testTag("stakes-you"),
            )
        }
        scenario.players.forEach { p ->
            Row(Modifier.fillMaxWidth().roundListInset().heightIn(min = 22.dp).testTag("stakes-player-${p.name}"), verticalAlignment = Alignment.CenterVertically) {
                Text(if (p.crewName != null) stringResource(R.string.stakes_player_line, p.name, p.crewName) else p.name, style = MaterialTheme.typography.labelSmall, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(stringResource(R.string.stakes_pts, p.contribution), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun CrewRow(crew: StakesCrew, members: List<String>) {
    val color = Color(crewColorArgb(crew.crewId))
    Column(Modifier.fillMaxWidth().roundListInset().padding(vertical = 2.dp)) {
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.25f)).padding(horizontal = 10.dp, vertical = 4.dp).testTag("stakes-crew-${crew.crewId}"), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(color, CircleShape))
            Text(stringResource(R.string.stakes_crew_line, crew.name, crew.roundScore, crew.positionAfter, crewMove(crew.passed)), style = MaterialTheme.typography.labelSmall, modifier = Modifier.weight(1f).padding(start = 6.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (members.isNotEmpty()) {
            Text(
                members.joinToString(", "),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 10.dp, top = 2.dp).testTag("stakes-counted-${crew.crewId}"),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
