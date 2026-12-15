package dev.convocados.ui.screen.settings

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.res.stringResource
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.R
import dev.convocados.data.api.ApiException
import dev.convocados.data.api.CompetitionRequest
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.OrganizerAutomation
import dev.convocados.data.api.Player
import dev.convocados.data.repository.UserRepository
import dev.convocados.ui.screen.create.SPORT_PRESETS
import dev.convocados.ui.screen.event.SectionTitle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import javax.inject.Inject
import kotlin.math.roundToInt

@HiltViewModel
class EventSettingsViewModel @Inject constructor(
    private val api: ConvocadosApi,
    private val repository: dev.convocados.data.repository.EventRepository,
    private val userRepository: UserRepository,
) : ViewModel() {
    private val _event = MutableStateFlow<EventDetail?>(null)
    val event: StateFlow<EventDetail?> = _event
    private val _loading = MutableStateFlow(true)
    val loading: StateFlow<Boolean> = _loading
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message
    private val _viewerId = MutableStateFlow<String?>(null)
    /** The signed-in viewer, so handing the game over stays the owner's alone. */
    val viewerId: StateFlow<String?> = _viewerId
    private val _lockMessage = MutableStateFlow(false)

    /** The competition save hit the Season-lock 409; the screen renders the localized copy. */
    val lockMessage: StateFlow<Boolean> = _lockMessage

    fun clearMessage() {
        _message.value = null
        _lockMessage.value = false
    }

    fun loadViewer() {
        viewModelScope.launch {
            // Seed from the profile the app already cached: a failed or expired profile
            // refresh must not hide the owner-only hand-over control the organizer came for.
            _viewerId.value = userRepository.userProfile.first()?.id ?: _viewerId.value
            runCatching { _viewerId.value = api.fetchUserInfo().id }
        }
    }

    fun load(id: String) {
        viewModelScope.launch {
            _loading.value = true
            runCatching { _event.value = api.fetchEvent(id) }
            _loading.value = false
        }
    }

    fun saveTitle(id: String, title: String) = exec { api.updateTitle(id, title); load(id) }
    fun saveLocation(id: String, loc: String) = exec { api.updateLocation(id, loc); load(id) }
    fun saveSport(id: String, s: String) = exec { api.updateSport(id, s); load(id) }
    fun togglePublic(id: String, v: Boolean) = exec { api.updateVisibility(id, v); load(id) }
    fun toggleElo(id: String, v: Boolean) = exec { api.updateElo(id, v); load(id) }
    fun toggleHideEloInTeams(id: String, v: Boolean) = exec { api.updateHideEloInTeams(id, v); load(id) }
    fun toggleSplitCosts(id: String, v: Boolean) = exec { api.updateSplitCosts(id, v); load(id) }
    fun toggleReminder(id: String, field: String, v: Boolean) = exec { api.updateReminderTiming(id, field, v); load(id) }
    fun toggleBalanced(id: String, v: Boolean) = exec { api.updateBalanced(id, v); load(id) }
    fun toggleShowCompetitiveData(id: String, v: Boolean) = exec { api.updateShowCompetitiveData(id, v); load(id) }
    fun toggleManualRating(id: String, v: Boolean) = exec { api.updateAllowManualRating(id, v); load(id) }
    fun toggleMvp(id: String, v: Boolean) = exec { api.updateMvpEnabled(id, v); load(id) }
    fun toggleMvpElo(id: String, v: Boolean) = exec { api.updateMvpEloEnabled(id, v); load(id) }
    fun toggleAutoConfirm(id: String, v: Boolean) = saveAutoConfirm(id) { api.updateAutoConfirmEnabled(id, v) }
    fun saveAutoConfirmThreshold(id: String, v: Int) =
        saveAutoConfirm(id) { api.updateAutoConfirmThreshold(id, OrganizerAutomation.coerceAutoConfirmThreshold(v)) }

    /** A rejected auto-confirm write reloads the persisted Event instead of leaving the optimistic switch looking saved. */
    private fun saveAutoConfirm(id: String, block: suspend () -> Unit) = viewModelScope.launch {
        runCatching { block(); _message.value = null }
            .onFailure { _message.value = it.message ?: "Request failed" }
        load(id)
    }

    fun saveDuration(id: String, minutes: Int) = exec { api.updateDuration(id, minutes); load(id) }
    fun savePassword(id: String, pw: String?) = exec { api.updatePassword(id, pw); load(id) }
    fun archive(id: String) = exec { repository.archiveEvent(id); _event.value = _event.value?.copy(archivedAt = "archived") }
    fun unarchive(id: String) = exec { repository.unarchiveEvent(id); load(id) }
    /**
     * Hands the game over and reports whether the server accepted it, so the confirm
     * dialog can stay open on a rejected write instead of closing as if the organizer
     * had already given the game away.
     */
    suspend fun transferOwnership(id: String, targetUserId: String): Boolean = try {
        api.transferOwnership(id, targetUserId)
        _message.value = null
        load(id)
        true
    } catch (e: Exception) {
        _message.value = e.message ?: "Request failed"
        load(id)
        false
    }

    fun toggleCompetition(id: String, enabled: Boolean) = viewModelScope.launch {
        runCatching {
            api.updateCompetition(id, CompetitionRequest(enabled = enabled))
            _message.value = null
            _lockMessage.value = false
            load(id)
        }.onFailure { e ->
            // The rejected write must not become the shown state: read the persisted
            // Event back, and let the screen show the localized Season-lock copy.
            if (e is ApiException && e.code == 409) {
                _lockMessage.value = true
                _message.value = null
            } else {
                _message.value = e.message ?: "Request failed"
            }
            load(id)
        }
    }

    private fun exec(block: suspend () -> Unit) { viewModelScope.launch { runCatching { block() } } }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EventSettingsScreen(
    eventId: String, onBack: () -> Unit,
    onRankings: () -> Unit, onPayments: () -> Unit, onLog: () -> Unit, onAttendance: () -> Unit,
    viewModel: EventSettingsViewModel = hiltViewModel(),
) {
    val event by viewModel.event.collectAsState()
    val loading by viewModel.loading.collectAsState()
    val message by viewModel.message.collectAsState()
    val viewerId by viewModel.viewerId.collectAsState()
    val lockMessage by viewModel.lockMessage.collectAsState()
    val lockText = stringResource(R.string.competitive_settings_locked)
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(eventId) { viewModel.load(eventId); viewModel.loadViewer() }
    LaunchedEffect(message, lockMessage) {
        if (lockMessage) {
            snackbarHostState.showSnackbar(lockText)
            viewModel.clearMessage()
        } else {
            message?.let {
                snackbarHostState.showSnackbar(it)
                viewModel.clearMessage()
            }
        }
    }

    var title by remember(event) { mutableStateOf(event?.title ?: "") }
    var location by remember(event) { mutableStateOf(event?.location ?: "") }
    var sport by remember(event) { mutableStateOf(event?.sport ?: "") }
    var isPublic by remember(event) { mutableStateOf(event?.isPublic ?: false) }
    var eloEnabled by remember(event) { mutableStateOf(event?.eloEnabled ?: false) }
    var rankEnabled by remember(event) { mutableStateOf(event?.rankEnabled ?: true) }
    var hideEloInTeams by remember(event) { mutableStateOf(event?.hideEloInTeams ?: false) }
    var splitCosts by remember(event) { mutableStateOf(event?.splitCostsEnabled ?: false) }
    var showCompetitiveData by remember(event) { mutableStateOf(event?.showCompetitiveData ?: true) }
    var allowManualRating by remember(event) { mutableStateOf(event?.allowManualRating ?: false) }
    var mvpEnabled by remember(event) { mutableStateOf(event?.mvpEnabled ?: false) }
    var mvpEloEnabled by remember(event) { mutableStateOf(event?.mvpEloEnabled ?: false) }
    var autoConfirmEnabled by remember(event) { mutableStateOf(event?.autoConfirmEnabled ?: false) }
    var autoConfirmThreshold by remember(event) {
        mutableStateOf(
            event?.autoConfirmThreshold?.let { OrganizerAutomation.coerceAutoConfirmThreshold(it) }
                ?: OrganizerAutomation.AUTO_CONFIRM_DEFAULT_THRESHOLD,
        )
    }
    var reminder24h by remember(event) { mutableStateOf(event?.reminder24h ?: true) }
    var reminder2h by remember(event) { mutableStateOf(event?.reminder2h ?: true) }
    var reminder1h by remember(event) { mutableStateOf(event?.reminder1h ?: false) }
    var durationMinutes by remember(event) { mutableStateOf(event?.durationMinutes?.toString() ?: "60") }
    var showPassword by remember { mutableStateOf(false) }
    var password by remember { mutableStateOf("") }

    val scrollBehavior = TopAppBarDefaults.enterAlwaysScrollBehavior()
    Scaffold(
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            TopAppBar(scrollBehavior = scrollBehavior, title = { Text(stringResource(R.string.event_settings)) }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } }, colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background))
        },
        containerColor = MaterialTheme.colorScheme.background,
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        if (loading) { Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { CircularProgressIndicator(color = MaterialTheme.colorScheme.primary) }; return@Scaffold }
        val ev = event ?: return@Scaffold

        Column(Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(16.dp)) {
            // Hero header
            val accent = MaterialTheme.colorScheme.primary
            Box(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                    .background(Brush.verticalGradient(listOf(accent.copy(alpha = 0.35f), MaterialTheme.colorScheme.surface)))
                    .padding(16.dp),
            ) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onBack, modifier = Modifier.size(36.dp)) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) }
                        Spacer(Modifier.weight(1f))
                    }
                    Text(ev.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.ExtraBold)
                    Text(stringResource(R.string.event_settings), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Spacer(Modifier.height(8.dp))

            // Title
            SettingsLabel(stringResource(R.string.game_title))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(value = title, onValueChange = { title = it }, modifier = Modifier.weight(1f), singleLine = true)
                SaveButton { viewModel.saveTitle(eventId, title.trim()) }
            }

            // Location
            SettingsLabel(stringResource(R.string.location))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(value = location, onValueChange = { location = it }, modifier = Modifier.weight(1f), singleLine = true)
                SaveButton { viewModel.saveLocation(eventId, location.trim()) }
            }

            // Duration
            SettingsLabel(stringResource(R.string.duration))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(value = durationMinutes, onValueChange = { durationMinutes = it.filter { c -> c.isDigit() } }, modifier = Modifier.width(100.dp), singleLine = true)
                Text("min", color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.weight(1f))
                SaveButton { durationMinutes.toIntOrNull()?.let { viewModel.saveDuration(eventId, it) } }
            }

            // Sport
            SettingsLabel(stringResource(R.string.sport))
            Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SPORT_PRESETS.forEach { s ->
                    FilterChip(selected = sport == s.id, onClick = { sport = s.id; viewModel.saveSport(eventId, s.id) }, label = { Text(s.label) },
                        colors = FilterChipDefaults.filterChipColors(selectedContainerColor = MaterialTheme.colorScheme.primaryContainer, selectedLabelColor = MaterialTheme.colorScheme.onPrimaryContainer))
                }
            }

            // General
            SectionTitle(stringResource(R.string.general))
            ToggleRow(stringResource(R.string.public_game), isPublic) { isPublic = it; viewModel.togglePublic(eventId, it) }

            // Competition (ADR 0031)
            SectionTitle(stringResource(R.string.competition_settings))
            if (ev.competitionLocked) {
                Text(
                    stringResource(R.string.competitive_settings_locked),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(bottom = 8.dp),
                )
            }
            ToggleRow(
                stringResource(R.string.competitive_rankings),
                eloEnabled && rankEnabled,
                enabled = !ev.competitionLocked,
            ) {
                // Optimistic like the web switch; a 409 reloads the persisted Event.
                eloEnabled = it
                rankEnabled = it
                if (!it) {
                    hideEloInTeams = true
                    mvpEloEnabled = false
                }
                viewModel.toggleCompetition(eventId, it)
            }
            Text(
                stringResource(R.string.competitive_rankings_desc),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            SettingsLabel(stringResource(R.string.advanced_settings))
            ToggleRow(stringResource(R.string.hide_elo_teams), hideEloInTeams, enabled = eloEnabled) { hideEloInTeams = it; viewModel.toggleHideEloInTeams(eventId, it) }
            Text(
                stringResource(R.string.hide_elo_teams_desc),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            ToggleRow(stringResource(R.string.allow_manual_rating), allowManualRating, enabled = eloEnabled) { allowManualRating = it; viewModel.toggleManualRating(eventId, it) }
            ToggleRow(stringResource(R.string.show_competitive_data), showCompetitiveData) { showCompetitiveData = it; viewModel.toggleShowCompetitiveData(eventId, it) }

            // Features
            SectionTitle(stringResource(R.string.features))
            ToggleRow(stringResource(R.string.split_costs), splitCosts) { splitCosts = it; viewModel.toggleSplitCosts(eventId, it) }
            ToggleRow(stringResource(R.string.mvp_voting), mvpEnabled) { mvpEnabled = it; viewModel.toggleMvp(eventId, it) }
            ToggleRow(stringResource(R.string.mvp_elo), mvpEloEnabled, enabled = mvpEnabled) { mvpEloEnabled = it; viewModel.toggleMvpElo(eventId, it) }
            // ADR 0018: regulars only exist on a recurring game — the web hides this there too,
            // and the server reader returns nobody for a one-off even if the flag was set.
            if (ev.isRecurring) {
                ToggleRow(stringResource(R.string.auto_confirm_enabled), autoConfirmEnabled) { autoConfirmEnabled = it; viewModel.toggleAutoConfirm(eventId, it) }
                if (autoConfirmEnabled) {
                    Text(
                        stringResource(R.string.auto_confirm_desc),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(bottom = 8.dp),
                    )
                    Text(
                        "${stringResource(R.string.auto_confirm_threshold)}: $autoConfirmThreshold",
                        color = MaterialTheme.colorScheme.onSurface,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Slider(
                        value = autoConfirmThreshold.toFloat(),
                        onValueChange = { autoConfirmThreshold = OrganizerAutomation.coerceAutoConfirmThreshold(it.roundToInt()) },
                        onValueChangeFinished = { viewModel.saveAutoConfirmThreshold(eventId, autoConfirmThreshold) },
                        modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag("auto-confirm-threshold"),
                        valueRange = OrganizerAutomation.AUTO_CONFIRM_MIN_THRESHOLD.toFloat()..OrganizerAutomation.AUTO_CONFIRM_MAX_THRESHOLD.toFloat(),
                        steps = OrganizerAutomation.AUTO_CONFIRM_MAX_THRESHOLD - OrganizerAutomation.AUTO_CONFIRM_MIN_THRESHOLD - 1,
                    )
                }
            }

            // Reminders
            SectionTitle(stringResource(R.string.game_reminders))
            ToggleRow(stringResource(R.string.reminder_24h), reminder24h) { reminder24h = it; viewModel.toggleReminder(eventId, "reminder24h", it) }
            ToggleRow(stringResource(R.string.reminder_2h), reminder2h) { reminder2h = it; viewModel.toggleReminder(eventId, "reminder2h", it) }
            ToggleRow(stringResource(R.string.reminder_1h), reminder1h) { reminder1h = it; viewModel.toggleReminder(eventId, "reminder1h", it) }

            // Password
            SectionTitle(stringResource(R.string.access))
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp), onClick = { showPassword = !showPassword }) {
                Text(if (ev.hasPassword) stringResource(R.string.password_set) else stringResource(R.string.set_password), color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(14.dp))
            }
            if (showPassword) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(value = password, onValueChange = { password = it }, placeholder = { Text(stringResource(R.string.new_password_placeholder)) }, modifier = Modifier.weight(1f), singleLine = true)
                    SaveButton { viewModel.savePassword(eventId, password.ifBlank { null }); showPassword = false; password = "" }
                }
            }

            // Danger zone
            SectionTitle(stringResource(R.string.danger_zone))

            // Transfer Ownership (owner only)
            TransferOwnershipSection(
                ownerId = ev.ownerId,
                viewerId = viewerId,
                players = ev.players,
                onTransfer = { viewModel.transferOwnership(eventId, it) },
            )

            Button(
                onClick = { if (ev.archivedAt != null) viewModel.unarchive(eventId) else { viewModel.archive(eventId); onBack() } },
                modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.errorContainer),
            ) { Text(if (ev.archivedAt != null) stringResource(R.string.unarchive_game) else stringResource(R.string.archive_game), color = MaterialTheme.colorScheme.onErrorContainer, fontWeight = FontWeight.Bold) }

            // Navigation
            Spacer(Modifier.height(16.dp))
            NavButton(stringResource(R.string.rankings_elo), Icons.Default.EmojiEvents, onRankings)
            NavButton(stringResource(R.string.payments), Icons.Default.Payments, onPayments)
            NavButton(stringResource(R.string.event_log), Icons.AutoMirrored.Filled.List, onLog)
            NavButton(stringResource(R.string.attendance_stats), Icons.Default.CalendarMonth, onAttendance)
            Spacer(Modifier.height(40.dp))
        }
    }
}

/**
 * Handing the game over, in the Danger zone. The owner alone sees it: an admin can manage the
 * game but cannot give it away. Choosing a person names them once, and only the confirm sends.
 */
@Composable
internal fun TransferOwnershipSection(
    ownerId: String?,
    viewerId: String?,
    players: List<Player>,
    onTransfer: suspend (String) -> Boolean,
) {
    val scope = rememberCoroutineScope()
    if (ownerId == null || viewerId == null || viewerId != ownerId) return
    val candidates = players.filter { it.userId != null && it.userId != ownerId }
    var open by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<Player?>(null) }
    val close = { open = false; selected = null }

    Button(
        onClick = { open = true },
        modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag("transfer-open"),
        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
        enabled = candidates.isNotEmpty(),
    ) { Text(stringResource(R.string.transfer_ownership), color = MaterialTheme.colorScheme.onSecondaryContainer, fontWeight = FontWeight.Bold) }

    if (open) {
        AlertDialog(
            onDismissRequest = close,
            modifier = Modifier.testTag("transfer-dialog"),
            title = { Text(stringResource(R.string.transfer_ownership)) },
            text = {
                Column {
                    if (selected == null) {
                        Text(stringResource(R.string.select_transfer_player), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        Spacer(Modifier.height(8.dp))
                        candidates.forEach { player ->
                            TextButton(
                                onClick = { selected = player },
                                modifier = Modifier.fillMaxWidth().testTag("transfer-candidate-${player.id}"),
                            ) { Text(player.name, color = MaterialTheme.colorScheme.onSurface) }
                        }
                    } else {
                        Text(selected!!.name, color = MaterialTheme.colorScheme.onSurface, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                        Text(stringResource(R.string.transfer_ownership_confirm), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            },
            confirmButton = {
                if (selected != null) {
                    TextButton(
                        onClick = {
                            val target = selected?.userId
                            if (target != null) scope.launch { if (onTransfer(target)) close() }
                        },
                        modifier = Modifier.testTag("transfer-confirm"),
                    ) { Text(stringResource(R.string.transfer_ownership)) }
                }
            },
            dismissButton = {
                if (selected != null) {
                    TextButton(onClick = { selected = null }, modifier = Modifier.testTag("transfer-back")) { Text(stringResource(R.string.back)) }
                } else {
                    TextButton(onClick = close, modifier = Modifier.testTag("transfer-cancel")) { Text(stringResource(R.string.cancel)) }
                }
            },
        )
    }
}

@Composable private fun SettingsLabel(text: String) = Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(top = 16.dp, bottom = 6.dp))
@Composable private fun SaveButton(onClick: () -> Unit) = Button(onClick = onClick, colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) { Text(stringResource(R.string.save), color = MaterialTheme.colorScheme.onPrimaryContainer, style = MaterialTheme.typography.labelMedium) }
@Composable private fun NavButton(text: String, icon: androidx.compose.ui.graphics.vector.ImageVector, onClick: () -> Unit) = Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp), onClick = onClick) { Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) { Icon(icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp)); Text(text, color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.labelLarge) } }

@Composable
private fun ToggleRow(label: String, checked: Boolean, enabled: Boolean = true, onCheckedChange: (Boolean) -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
            Switch(checked = checked, onCheckedChange = onCheckedChange, enabled = enabled, colors = SwitchDefaults.colors(checkedThumbColor = MaterialTheme.colorScheme.primary, checkedTrackColor = MaterialTheme.colorScheme.primaryContainer))
        }
    }
}
