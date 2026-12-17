package dev.convocados.ui.screen.event.story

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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import dev.convocados.R
import dev.convocados.data.api.PayerCandidate
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.screen.payments.PayerAnnouncement
import dev.convocados.ui.screen.payments.PayerCardViewModel
import dev.convocados.ui.theme.style
import kotlinx.coroutines.delay

/**
 * The coming game's collector, as one quiet line under its meta: who is collecting, and the one thing the viewer can do
 * about it. When the game ends, the reminder to pay goes out naming that person, so this is the only place to arrange
 * it in advance. It says nothing for a game with no price or no tracked payments. This line is also the ONLY place the
 * page names the payer for the next game: there is no second card for it.
 *
 * An owner/admin may name someone else: the "Choose who"/"Change" action opens a picker right here (the same dialog as
 * the web PayerCard), using `canManage` and the roster `candidates` the server sent. There is no trip to another screen.
 *
 * [enabled]: the game has a price, the viewer is signed in and may see it, and the game is still ahead.
 */
@Composable
fun WhoCollects(
    eventId: String,
    enabled: Boolean,
    recapVisible: Boolean,
    onAddDetails: (path: String) -> Unit,
    modifier: Modifier = Modifier,
    viewModel: PayerCardViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val busy by viewModel.busy.collectAsState()
    val error by viewModel.error.collectAsState()
    val announced by viewModel.announcement.collectAsState()
    val assignGeneration by viewModel.assignGeneration.collectAsState()
    LaunchedEffect(eventId, enabled) { if (enabled) viewModel.load(eventId) }
    // Read again when the app comes back, so details added on the profile meanwhile are not asked for twice.
    LifecycleResumeEffect(eventId, enabled) {
        if (enabled) viewModel.load(eventId)
        onPauseOrDispose { }
    }
    LaunchedEffect(announced) { if (announced != null) { delay(4000); viewModel.clearAnnouncement() } }
    if (!enabled) return
    val line = whoCollectsLine(state) as? WhoCollectsLine.Shown ?: return
    val said = when (announced) {
        PayerAnnouncement.Claimed -> stringResource(R.string.story_collect_done_claim)
        PayerAnnouncement.StoodDown -> stringResource(R.string.story_collect_done_stand_down)
        null -> ""
    }
    WhoCollectsView(
        line = line,
        recapVisible = recapVisible,
        busy = busy,
        failed = error != null,
        announcement = said,
        detailsPath = state?.payerDetailsUrl,
        candidates = state?.candidates.orEmpty(),
        assignGeneration = assignGeneration,
        onClaim = { viewModel.claim(eventId) },
        onStandDown = { viewModel.standDown(eventId) },
        onAssign = { viewModel.assign(eventId, it) },
        onDismissError = { viewModel.clearError() },
        onAddDetails = onAddDetails,
        modifier = modifier,
    )
}

/** The line itself: everything it says and does comes from [line], so it is the same on the JVM as on a phone. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun WhoCollectsView(
    line: WhoCollectsLine.Shown,
    recapVisible: Boolean,
    busy: Boolean,
    failed: Boolean,
    announcement: String,
    detailsPath: String?,
    candidates: List<PayerCandidate> = emptyList(),
    assignGeneration: Int = 0,
    onClaim: () -> Unit,
    onStandDown: () -> Unit,
    onAssign: (String) -> Unit,
    onDismissError: () -> Unit = {},
    onAddDetails: (path: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    var takeOver by rememberSaveable { mutableStateOf(false) }
    var chooseOpen by rememberSaveable { mutableStateOf(false) }
    var chosenId by rememberSaveable { mutableStateOf("") }
    // The count is sticky (the ViewModel survives rotation), so remember which generation the picker
    // was opened at: restoring an open picker must not be mistaken for a new assignment.
    var generationAtOpen by rememberSaveable { mutableStateOf(assignGeneration) }
    val collector = line.collector
    val label = stringResource(R.string.story_collect_label)
    val base = when {
        line.mine -> stringResource(R.string.story_collect_me)
        collector != null -> stringResource(R.string.payer_card_collecting, collector)
        else -> stringResource(R.string.payer_card_vacant)
    }
    // A recap of the last game may say who collected for IT: this line says it is about the next one.
    val sentence = if (recapVisible) stringResource(R.string.story_collect_next_game, base) else base

    // A successful assignment closes the picker and forgets the pick (web PayerCard.assign does the same).
    // Only a generation that advances past the one seen when the picker opened counts: a stale count
    // re-tested on a recreated composition would silently discard a restored pick.
    LaunchedEffect(assignGeneration) {
        if (assignmentAdvancedSinceOpen(assignGeneration, generationAtOpen)) { chooseOpen = false; chosenId = "" }
    }
    val closeChoose = {
        chooseOpen = false
        chosenId = ""
        onDismissError()
    }

    Column(modifier.fillMaxWidth().padding(top = 4.dp).semantics { contentDescription = label }.testTag("who-collects")) {
        // Always there, so a screen reader hears the change when it arrives.
        Box(Modifier.size(1.dp).semantics { liveRegion = LiveRegionMode.Polite; contentDescription = announcement }.testTag("collect-announcement"))
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.Center) {
            Text(
                sentence,
                style = StoryTextRole.Caption.style(),
                modifier = Modifier.heightIn(min = 44.dp).padding(vertical = 10.dp).testTag("collector-line"),
            )
            if (line.mine) QuietAction(stringResource(R.string.payer_card_stand_down), !busy, "collect-stand-down", onStandDown)
            if (line.canClaim) QuietAction(stringResource(R.string.payer_card_claim), !busy, "collect-claim", onClaim)
            if (line.canTakeOver && collector != null) {
                val aria = stringResource(R.string.payer_card_take_over, collector)
                QuietAction(stringResource(R.string.story_collect_take_over_confirm), !busy, "collect-take-over", { takeOver = true }, description = aria)
            }
            if (line.canChoose) {
                QuietAction(
                    stringResource(if (collector != null) R.string.story_collect_change else R.string.story_collect_choose),
                    true, "collect-choose",
                    { generationAtOpen = assignGeneration; chooseOpen = true },
                    bold = true,
                )
            }
        }
        if (line.needsDetails) {
            Column(Modifier.testTag("collect-needs-details")) {
                Text(stringResource(R.string.story_collect_needs_details), style = StoryTextRole.Caption.style())
                if (detailsPath != null) {
                    TextButton(onClick = { onAddDetails(detailsPath) }, modifier = Modifier.heightIn(min = 44.dp).testTag("collect-add-details")) {
                        Text(stringResource(R.string.story_collect_add_details), style = StoryTextRole.Label.style(), color = MaterialTheme.colorScheme.primary)
                    }
                }
            }
        }
        if (line.noDetails && collector != null) {
            Text(
                stringResource(R.string.story_collect_no_details, collector),
                style = StoryTextRole.Fine.style(),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("collect-no-details"),
            )
        }
        // While the picker is open its own error says what went wrong; one message, in one place.
        if (failed && !chooseOpen) {
            Text(
                stringResource(R.string.story_collect_error),
                style = StoryTextRole.Caption.style(),
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive }.testTag("collect-error"),
            )
        }
    }
    if (takeOver && collector != null) {
        AlertDialog(
            onDismissRequest = { takeOver = false },
            modifier = Modifier.testTag("collect-take-over-dialog"),
            title = { Text(stringResource(R.string.payer_card_take_over_title)) },
            text = { Text(stringResource(R.string.payer_card_take_over_body, collector)) },
            confirmButton = {
                TextButton(onClick = { takeOver = false; onClaim() }, modifier = Modifier.testTag("collect-take-over-confirm")) {
                    Text(stringResource(R.string.story_collect_take_over_confirm))
                }
            },
            dismissButton = { TextButton(onClick = { takeOver = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
    if (chooseOpen) {
        AlertDialog(
            onDismissRequest = closeChoose,
            modifier = Modifier.testTag("collect-choose-dialog"),
            title = { Text(stringResource(R.string.story_collect_choose_title)) },
            text = {
                Column {
                    Text(stringResource(R.string.story_collect_choose_label), style = StoryTextRole.Label.style())
                    Column(Modifier.selectableGroup().padding(top = 8.dp)) {
                        candidates.forEach { c ->
                            val selected = chosenId == c.eventPlayerId
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .selectable(selected = selected, role = Role.RadioButton, onClick = { chosenId = c.eventPlayerId })
                                    .testTag("collect-candidate-${c.eventPlayerId}"),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RadioButton(selected = selected, onClick = null)
                                Text(c.name, style = StoryTextRole.Caption.style(), modifier = Modifier.padding(start = 8.dp))
                            }
                        }
                    }
                    if (failed) {
                        Text(
                            stringResource(R.string.story_collect_error),
                            style = StoryTextRole.Caption.style(),
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(top = 8.dp)
                                .semantics { liveRegion = LiveRegionMode.Assertive }
                                .testTag("collect-choose-error"),
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = { onAssign(chosenId) },
                    enabled = !busy && chosenId.isNotEmpty(),
                    modifier = Modifier.testTag("collect-choose-save"),
                ) { Text(stringResource(R.string.save)) }
            },
            dismissButton = {
                TextButton(onClick = closeChoose, modifier = Modifier.testTag("collect-choose-cancel")) {
                    Text(stringResource(R.string.cancel))
                }
            },
        )
    }
}

@Composable
private fun QuietAction(text: String, enabled: Boolean, tag: String, onClick: () -> Unit, bold: Boolean = false, description: String? = null) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier
            .heightIn(min = 44.dp)
            .testTag(tag)
            .let { m -> if (description != null) m.semantics { contentDescription = description } else m },
    ) {
        Text(
            text,
            style = StoryTextRole.Label.style().let { if (bold) it.copy(fontWeight = FontWeight.Bold) else it },
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.then(Modifier),
        )
    }
}
