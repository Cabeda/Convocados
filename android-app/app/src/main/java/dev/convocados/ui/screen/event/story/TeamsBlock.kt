package dev.convocados.ui.screen.event.story

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Shuffle
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.TeamBalance
import dev.convocados.data.api.TeamMember
import dev.convocados.data.api.TeamResult
import dev.convocados.designsystem.StoryNumeralRole
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.screen.event.TeamFieldView
import dev.convocados.util.normalizeForMatch
import dev.convocados.ui.screen.event.TeamMoveAnimation
import dev.convocados.ui.screen.event.TeamViewMode
import dev.convocados.designsystem.ExpressiveMotion
import dev.convocados.ui.theme.expressiveMotion
import dev.convocados.ui.theme.style
import kotlinx.coroutines.delay

/** What the Teams block draws. The screen decides all of it from the event; this block only renders. */
data class TeamsUi(
    /** Exactly two, once drawn. */
    val teams: List<TeamResult>,
    val sport: String?,
    /** The viewer's team (0 or 1): highlighted. */
    val viewerTeam: Int?,
    val viewerName: String?,
    /** May this viewer move people between teams? */
    val canMove: Boolean,
    /** A number beside a name: only passed when the game is balanced and the organizer has not hidden it. */
    val ratings: Map<String, Int>?,
    /** The person's preferred position, by name. Empty when positions are off. */
    val positions: Map<String, String>,
    /** Roster id by name: a move is sent by id. A name with no id here has no move button. */
    val playerIds: Map<String, String>,
    /** Account id by name, for people linked to an account: a tap on the name opens their profile. */
    val userIds: Map<String, String> = emptyMap(),
    /** The list was not full when the teams were drawn. */
    val drawnEarly: Boolean,
    /** The name that just arrived in a team (a move that is in flight or just landed). */
    val arrived: String?,
    /** The name the viewer is asked "That's you?" about (see [claimableRow]): its row gets a "That's me" button. */
    val claimName: String? = null,
    val claimBusy: Boolean = false,
    /** The organizer renames a team: a pencil beside each heading. */
    val canRename: Boolean = false,
    /** The Crew each person plays for, by name: only when the season has stakes for this lineup. */
    val crews: Map<String, String> = emptyMap(),
    /** Each team's Crews with their round score for the selected result ([teamOne, teamTwo]); null when there are none. */
    val crewChips: List<List<CrewChip>>? = null,
    /** There is a "What's at stake" to open. */
    val hasStakes: Boolean = false,
    /** Each side's win chance and whether it is even; null hides the line. */
    val balance: TeamBalance? = null,
)

/** The chips sit in the pitch view from a tablet width up: on a phone they would crowd the pitch (the web hides them below 600 dp too). */
private const val CHIPS_MIN_WIDTH_DP = 600

/** How long the teams take to unfold when they appear while the page is open. */
private const val REVEAL_MS = 280

/** The block says "Team 1"/"Team 2" until the group chose a name. */
@Composable
fun teamLabel(name: String, index: Int): String = when (val title = teamTitle(name, index)) {
    TeamTitle.Stock -> stringResource(if (index == 0) R.string.story_tb_team_1 else R.string.story_tb_team_2)
    is TeamTitle.Custom -> title.name
}

/**
 * Teams for the next game, flat on the page. Once they exist they ARE the roster, grouped, and take the line-up's
 * place: the page never lists a name twice. A viewer sees the teams; the organizer also gets [DrawRow].
 *
 * The block unfolds once when the teams appear while the page is open, never when it is opened onto teams that were
 * drawn yesterday (a screen reader hears "Teams are ready" once, as a polite live region).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TeamsSection(
    ui: TeamsUi,
    mode: TeamViewMode,
    onMode: (TeamViewMode) -> Unit,
    onMove: (playerId: String, playerName: String, toTeamOne: Boolean) -> Unit,
    onProfile: (String) -> Unit,
    modifier: Modifier = Modifier,
    onClaim: () -> Unit = {},
    onRename: (index: Int, name: String) -> Unit = { _, _ -> },
    onOpenStakes: () -> Unit = {},
) {
    val hasTeams = ui.teams.size == 2
    // What the page showed when it was first drawn: teams already there are plain, teams that arrive unfold.
    var shown by remember { mutableStateOf(hasTeams) }
    var announce by remember { mutableStateOf(false) }
    val reduced = expressiveMotion() == ExpressiveMotion.Reduced
    LaunchedEffect(hasTeams) {
        if (hasTeams && !shown) announce = true
        if (!hasTeams) announce = false
        shown = hasTeams
    }
    val ready = stringResource(R.string.story_tb_ready)
    // Always there, so a screen reader hears the text when it arrives: a region that appears with its text is often missed.
    Box(
        Modifier
            .size(1.dp)
            .semantics { liveRegion = LiveRegionMode.Polite; contentDescription = if (announce) ready else ""; testTag = "teams-announcement" },
    )
    AnimatedVisibility(
        visible = hasTeams,
        enter = if (reduced) EnterTransition.None else expandVertically(tween(REVEAL_MS)) + fadeIn(tween(REVEAL_MS)),
        modifier = modifier,
    ) {
        Column(Modifier.fillMaxWidth().testTag("teams")) {
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.story_tb_teams),
                    style = StoryTextRole.Section.style(),
                    modifier = Modifier.weight(1f).semantics { heading(); testTag = "teams-heading" },
                )
                TextButton(
                    onClick = { onMode(if (mode == TeamViewMode.List) TeamViewMode.Field else TeamViewMode.List) },
                    modifier = Modifier.heightIn(min = 44.dp).testTag("teams-view-toggle"),
                ) {
                    Text(
                        stringResource(if (mode == TeamViewMode.List) R.string.story_tb_pitch_view else R.string.story_tb_list_view),
                        style = StoryTextRole.Label.style(),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
            if (ui.drawnEarly) {
                Text(
                    stringResource(R.string.story_tb_drawn_early),
                    style = StoryTextRole.Fine.style(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("teams-drawn-early"),
                )
            }
            if (ui.teams.size == 2) {
                ui.balance?.takeIf { it.percent.size == 2 }?.let { b ->
                    val line = "${teamLabel(ui.teams[0].name, 0)} ${b.percent[0]}% · ${b.percent[1]}% ${teamLabel(ui.teams[1].name, 1)}"
                    Text(
                        if (b.balanced) "$line · ${stringResource(R.string.teams_balanced)}" else line,
                        style = StoryTextRole.Fine.style(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.testTag("team-balance"),
                    )
                }
                if (mode == TeamViewMode.Field) {
                    val wide = LocalConfiguration.current.screenWidthDp >= CHIPS_MIN_WIDTH_DP
                    ui.crewChips?.takeIf { wide && it.any(List<CrewChip>::isNotEmpty) }?.let { chips ->
                        FlowRow(
                            Modifier.fillMaxWidth().padding(top = 8.dp).testTag("crew-chips"),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) { chips.flatten().forEach { CrewChipView(it, withPlace = false) } }
                    }
                    TeamFieldView(
                        teams = ui.teams,
                        sport = ui.sport,
                        ratings = ui.ratings,
                        playerIds = ui.playerIds,
                        canEdit = ui.canMove,
                        onMove = onMove,
                        modifier = Modifier.padding(top = 8.dp),
                        labels = ui.teams.mapIndexed { i, t -> teamLabel(t.name, i) },
                        viewerTeam = ui.viewerTeam,
                        viewerName = ui.viewerName,
                        positions = ui.positions,
                    )
                } else {
                    TeamColumns(ui, onMove, onProfile, Modifier.padding(top = 8.dp), onClaim, onRename)
                }
            }
            if (ui.hasStakes) {
                TextButton(onClick = onOpenStakes, modifier = Modifier.heightIn(min = 44.dp).testTag("stakes-open")) {
                    Text(stringResource(R.string.story_stakes_title), style = StoryTextRole.Label.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
private fun positionLabel(position: String?): String? = when (position) {
    "GK" -> stringResource(R.string.position_gk)
    "DEF" -> stringResource(R.string.position_def)
    "MID" -> stringResource(R.string.position_mid)
    "FWD" -> stringResource(R.string.position_fwd)
    else -> null
}

/**
 * Two flat columns, "Team 1" and "Team 2", the viewer's own team underlined in the primary colour. A name is the whole
 * name, as in the line-up it came from (it wraps rather than shortens); the one-tap arrow is the way to change teams
 * on a phone. A mouse's drag handle is a web-only extra: a thumb never gets one.
 */
@Composable
fun TeamColumns(
    ui: TeamsUi,
    onMove: (playerId: String, playerName: String, toTeamOne: Boolean) -> Unit,
    onProfile: (String) -> Unit,
    modifier: Modifier = Modifier,
    onClaim: () -> Unit = {},
    onRename: (index: Int, name: String) -> Unit = { _, _ -> },
) {
    // One field open at a time; it starts from the name the column shows, so what is typed is what the group will see.
    var editing by rememberSaveable { mutableStateOf<Int?>(null) }
    var draft by rememberSaveable { mutableStateOf("") }
    Row(modifier.fillMaxWidth().testTag("team-columns"), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        ui.teams.forEachIndexed { index, team ->
            val mine = ui.viewerTeam == index
            val label = teamLabel(team.name, index)
            val otherIndex = if (index == 0) 1 else 0
            val otherLabel = teamLabel(ui.teams[otherIndex].name, otherIndex)
            val youTag = stringResource(R.string.story_ng_you_tag)
            Column(Modifier.weight(1f).testTag("team-col-$index")) {
                val save = {
                    val to = renamedTo(index, team.name, label, draft)
                    editing = null
                    if (to != null) onRename(index, to)
                }
                Column(
                    Modifier
                        .fillMaxWidth()
                        .drawUnderline(if (mine) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant)
                        .padding(bottom = 2.dp),
                ) {
                    if (editing == index) {
                        val renameLabel = stringResource(R.string.story_tb_rename_team, label)
                        val focus = remember { FocusRequester() }
                        LaunchedEffect(Unit) { focus.requestFocus() }
                        OutlinedTextField(
                            value = draft,
                            onValueChange = { draft = it.take(TEAM_NAME_MAX) },
                            singleLine = true,
                            textStyle = StoryTextRole.Caption.style(),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { save() }),
                            modifier = Modifier
                                .fillMaxWidth()
                                .focusRequester(focus)
                                .semantics { contentDescription = renameLabel }
                                .testTag("team-rename-field-$index"),
                        )
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            IconButton(onClick = { save() }, modifier = Modifier.size(44.dp).testTag("team-rename-save-$index")) {
                                Icon(Icons.Default.Check, stringResource(R.string.story_tb_save_name), modifier = Modifier.size(20.dp))
                            }
                            IconButton(onClick = { editing = null }, modifier = Modifier.size(44.dp).testTag("team-rename-cancel-$index")) {
                                Icon(Icons.Default.Close, stringResource(R.string.cancel), modifier = Modifier.size(20.dp))
                            }
                        }
                    } else {
                        Row(Modifier.fillMaxWidth().heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                label,
                                style = StoryNumeralRole.Sm.style(),
                                color = if (mine) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onBackground,
                                modifier = Modifier
                                    .weight(1f)
                                    .semantics { contentDescription = if (mine) "$label ($youTag)" else label; heading(); testTag = "team-heading-$index" },
                            )
                            if (ui.canRename) {
                                IconButton(
                                    onClick = { draft = label; editing = index },
                                    modifier = Modifier.size(44.dp).testTag("team-rename-$index"),
                                ) {
                                    Icon(
                                        Icons.Default.Edit,
                                        stringResource(R.string.story_tb_rename_team, label),
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                            }
                        }
                    }
                }
                team.members.forEach { member ->
                    androidx.compose.runtime.key(member.name) {
                        TeamPlayerRow(
                            member = member,
                            me = mine && !ui.viewerName.isNullOrEmpty() && member.name == ui.viewerName,
                            rating = ui.ratings?.get(member.name),
                            position = ui.positions[member.name],
                            moveToLabel = otherLabel,
                            moveToTeamOne = index == 1,
                            playerId = ui.playerIds[member.name].takeIf { ui.canMove },
                            arriving = ui.arrived == member.name,
                            onMove = onMove,
                            userId = ui.userIds[member.name],
                            onProfile = onProfile,
                            crew = ui.crews[member.name]?.takeIf { normalizeForMatch(it) != normalizeForMatch(label) },
                            claim = onClaim.takeIf { ui.claimName != null && member.name == ui.claimName },
                            claimBusy = ui.claimBusy,
                            toOtherIcon = if (index == 0) Icons.AutoMirrored.Filled.ArrowForward else Icons.AutoMirrored.Filled.ArrowBack,
                        )
                    }
                }
            }
        }
    }
}

/** The 2 dp rule under a column's heading: the viewer's own team in the primary colour. */
private fun Modifier.drawUnderline(color: Color): Modifier = drawBehind {
    val width = 2.dp.toPx()
    drawLine(color, Offset(0f, size.height - width / 2), Offset(size.width, size.height - width / 2), strokeWidth = width)
}

@Composable
private fun TeamPlayerRow(
    member: TeamMember,
    me: Boolean,
    rating: Int?,
    position: String?,
    moveToLabel: String,
    moveToTeamOne: Boolean,
    playerId: String?,
    arriving: Boolean,
    onMove: (playerId: String, playerName: String, toTeamOne: Boolean) -> Unit,
    userId: String?,
    onProfile: (String) -> Unit,
    crew: String?,
    claim: (() -> Unit)?,
    claimBusy: Boolean,
    toOtherIcon: androidx.compose.ui.graphics.vector.ImageVector,
) {
    val youTag = stringResource(R.string.story_ng_you_tag)
    val reduced = expressiveMotion() == ExpressiveMotion.Reduced
    // A person who has just been moved lights up once, then settles: the eye follows the name across.
    var lit by remember { mutableStateOf(false) }
    LaunchedEffect(arriving) {
        if (arriving) { lit = true; delay(650); lit = false }
    }
    val glow by animateColorAsState(
        if (lit && !reduced) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
        tween(if (reduced) 0 else 400),
        label = "team-arrival",
    )
    val positionText = positionLabel(position)
    val sub = listOfNotNull(crew, positionText, rating?.toString()).joinToString(" · ")
    val ratingSpoken = rating?.let { stringResource(R.string.story_tb_rating, it) }
    // A name that would be cut in the middle of a word beside the move arrow gets the whole column instead, and the
    // arrow drops under it. It only ever goes from beside to under, so the layout settles (no measure loop).
    var stacked by remember(member.name) { mutableStateOf(false) }
    val nameBlock: @Composable (Modifier) -> Unit = { m ->
        Column(
            m
                .heightIn(min = 44.dp)
                .let { x -> userId?.let { id -> x.clickable { onProfile(id) } } ?: x }
                .padding(vertical = 4.dp)
                .semantics(mergeDescendants = true) {
                    contentDescription = listOfNotNull(member.name + if (me) " ($youTag)" else "", crew, ratingSpoken, positionText).joinToString(", ")
                },
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                member.name,
                style = StoryTextRole.Body.style().copy(fontWeight = if (me) FontWeight.Bold else FontWeight.Normal),
                color = if (me) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onBackground,
                onTextLayout = { layout ->
                    if (!stacked && layout.lineCount > 1) {
                        val ends = (0 until layout.lineCount).map { layout.getLineEnd(it, visibleEnd = false) }
                        if (breaksMidWord(layout.layoutInput.text.text, ends)) stacked = true
                    }
                },
            )
            if (sub.isNotEmpty()) {
                Text(sub, style = StoryTextRole.Fine.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    val actions: @Composable () -> Unit = {
        if (claim != null) {
            TextButton(onClick = claim, enabled = !claimBusy, modifier = Modifier.heightIn(min = 44.dp).testTag("claim-mine")) {
                Text(stringResource(R.string.story_ng_claim_mine), style = StoryTextRole.Label.style())
            }
        }
        if (playerId != null) {
            IconButton(
                onClick = { onMove(playerId, member.name, moveToTeamOne) },
                modifier = Modifier.size(44.dp).testTag("team-player-move-${member.name}"),
            ) {
                Icon(
                    toOtherIcon,
                    contentDescription = stringResource(R.string.story_tb_move_to, member.name, moveToLabel),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
    val outer = Modifier
        .fillMaxWidth()
        .heightIn(min = 44.dp)
        .background(glow, RoundedCornerShape(8.dp))
        .testTag("team-player-${member.name}")
    if (stacked) {
        Column(outer) {
            nameBlock(Modifier.fillMaxWidth())
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) { actions() }
        }
    } else {
        Row(outer, verticalAlignment = Alignment.CenterVertically) {
            nameBlock(Modifier.weight(1f))
            actions()
        }
    }
}

/**
 * The organizer's one way to (re)draw: "Draw teams now" before there are teams, "Draw again" after. It asks first when
 * teams would be replaced or the list is not full, in plain words; a game that keeps ratings also asks how.
 * Where the organizer's other quiet actions (Manage lineup) belong, they share its row.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DrawRow(
    hasTeams: Boolean,
    count: Int,
    max: Int,
    canBalance: Boolean,
    balancedDefault: Boolean,
    busy: Boolean,
    onDraw: (balanced: Boolean) -> Unit,
    modifier: Modifier = Modifier,
    adminActions: @Composable () -> Unit = {},
) {
    var step by rememberSaveable { mutableStateOf<DrawStep?>(null) }
    val open = drawGateOpen(count)
    val label = stringResource(if (hasTeams) R.string.story_tb_draw_again else R.string.story_tb_draw_now)
    Column(modifier.fillMaxWidth().testTag("draw-row")) {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.Center) {
            val click = {
                when (val next = drawStep(hasTeams, count, max)) {
                    DrawStep.Now -> onDraw(balancedDefault)
                    else -> step = next
                }
            }
            val content: @Composable () -> Unit = {
                Icon(Icons.Default.Shuffle, null, Modifier.size(18.dp))
                Text(label, style = StoryTextRole.Label.style(), modifier = Modifier.padding(start = 8.dp))
            }
            if (hasTeams) {
                TextButton(onClick = click, enabled = open && !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("draw-button")) { content() }
            } else {
                OutlinedButton(onClick = click, enabled = open && !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("draw-button")) { content() }
            }
            adminActions()
        }
        if (!open) {
            Text(
                stringResource(R.string.story_tb_need_two),
                style = StoryTextRole.Fine.style(),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("draw-reason"),
            )
        }
    }
    step?.let { current ->
        DrawDialog(
            step = current, count = count, canBalance = canBalance, balancedDefault = balancedDefault,
            onClose = { step = null },
            onConfirm = { balanced -> step = null; onDraw(balanced) },
        )
    }
}

/** Asks before teams are replaced or drawn from a short list; a game with ratings also asks how. */
@Composable
fun DrawDialog(
    step: DrawStep,
    count: Int,
    canBalance: Boolean,
    balancedDefault: Boolean,
    onClose: () -> Unit,
    onConfirm: (balanced: Boolean) -> Unit,
) {
    var even by rememberSaveable { mutableStateOf(balancedDefault) }
    val redraw = step == DrawStep.Redraw
    AlertDialog(
        onDismissRequest = onClose,
        modifier = Modifier.testTag("draw-dialog"),
        title = { Text(stringResource(if (redraw) R.string.story_tb_redraw_title else R.string.story_tb_early_title)) },
        text = {
            Column {
                Text(if (redraw) stringResource(R.string.story_tb_redraw_body) else stringResource(R.string.story_tb_early_body, count))
                if (canBalance) {
                    val how = stringResource(R.string.story_tb_how)
                    Column(Modifier.selectableGroup().padding(top = 8.dp).semantics { contentDescription = how }) {
                        listOf(true to R.string.story_tb_how_even, false to R.string.story_tb_how_random).forEach { (value, text) ->
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .selectable(selected = even == value, role = Role.RadioButton, onClick = { even = value })
                                    .testTag(if (value) "draw-how-even" else "draw-how-random"),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RadioButton(selected = even == value, onClick = null)
                                Text(stringResource(text), modifier = Modifier.padding(start = 12.dp))
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(if (canBalance) even else balancedDefault) }, modifier = Modifier.testTag("draw-confirm")) {
                Text(stringResource(if (redraw) R.string.story_tb_draw_again else R.string.story_tb_draw_confirm))
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}

/** "3 players", in the viewer's language. */
@Composable
fun playerCountText(n: Int): String =
    if (n == 1) stringResource(R.string.story_tb_player_count_one, n) else stringResource(R.string.story_tb_player_count_other, n)
