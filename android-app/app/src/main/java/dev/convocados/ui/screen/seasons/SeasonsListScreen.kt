package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.R
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.SeasonSummary
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.time.LocalDate
import javax.inject.Inject

/**
 * ADR 0059. The server stores a cadence as a string or null; the picker calls
 * null "manual". One mapping keeps the write and the read in sync.
 */
object SeasonCadences {
    const val MANUAL = "manual"
    const val QUARTERLY = "quarterly"
    const val YEARLY = "yearly"
    const val LEAGUE = "portuguese-league"

    val ALL = listOf(MANUAL, QUARTERLY, YEARLY, LEAGUE)

    fun fromApi(value: String?): String = value ?: MANUAL
    fun toApi(choice: String): String? = if (choice == MANUAL) null else choice
}

@HiltViewModel
class SeasonsListViewModel @Inject constructor(
    private val api: ConvocadosApi,
) : ViewModel() {
    private val _seasons = MutableStateFlow<List<SeasonSummary>>(emptyList())
    val seasons: StateFlow<List<SeasonSummary>> = _seasons
    private val _canManage = MutableStateFlow(false)
    val canManage: StateFlow<Boolean> = _canManage
    private val _loading = MutableStateFlow(true)
    val loading: StateFlow<Boolean> = _loading
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error
    private val _creating = MutableStateFlow(false)
    val creating: StateFlow<Boolean> = _creating
    private val _createError = MutableStateFlow<String?>(null)
    val createError: StateFlow<String?> = _createError
    private val _created = MutableStateFlow(false)
    val created: StateFlow<Boolean> = _created
    private val _cadence = MutableStateFlow(SeasonCadences.MANUAL)
    val cadence: StateFlow<String> = _cadence
    private val _savingCadence = MutableStateFlow(false)
    val savingCadence: StateFlow<Boolean> = _savingCadence
    private val _cadenceError = MutableStateFlow<String?>(null)
    val cadenceError: StateFlow<String?> = _cadenceError
    private val _locked = MutableStateFlow(false)
    val locked: StateFlow<Boolean> = _locked

    fun load(eventId: String) {
        viewModelScope.launch {
            _loading.value = true
            _error.value = null
            runCatching { api.fetchSeasons(eventId) }
                .onSuccess {
                    _locked.value = it.locked
                    _seasons.value = it.seasons
                    _canManage.value = it.canManage
                    _cadence.value = SeasonCadences.fromApi(it.seasonCadence)
                }
                .onFailure { _error.value = it.message }
            _loading.value = false
        }
    }

    fun createSeason(eventId: String, name: String, opensAt: String, closesAt: String) {
        viewModelScope.launch {
            _creating.value = true
            _createError.value = null
            _created.value = false
            runCatching { api.createSeason(eventId, name.trim(), opensAt, closesAt) }
                .onSuccess { _created.value = true; load(eventId) }
                .onFailure { _createError.value = it.message }
            _creating.value = false
        }
    }

    fun clearCreateError() {
        _createError.value = null
        _created.value = false
    }

    /** ADR 0059: a picked cadence is saved before the list is re-read. */
    fun chooseCadence(eventId: String, choice: String) {
        if (choice == _cadence.value) return
        viewModelScope.launch {
            _savingCadence.value = true
            _cadenceError.value = null
            runCatching { api.setSeasonCadence(eventId, SeasonCadences.toApi(choice)) }
                .onSuccess {
                    _cadence.value = choice
                    load(eventId)
                }
                // A refused pick is not a failed read: keep the server's cadence,
                // the picker and the Season lists on screen, and explain why.
                .onFailure { _cadenceError.value = it.message }
            _savingCadence.value = false
        }
    }

    fun clearCadenceError() {
        _cadenceError.value = null
    }
}

private val TerminalStatuses = setOf("completed", "cancelled")

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun SeasonsListScreen(
    eventId: String,
    onBack: () -> Unit,
    onSeasonClick: (String) -> Unit,
    viewModel: SeasonsListViewModel = hiltViewModel(),
) {
    val seasons by viewModel.seasons.collectAsStateWithLifecycle()
    val loading by viewModel.loading.collectAsStateWithLifecycle()
    val error by viewModel.error.collectAsStateWithLifecycle()
    val canManage by viewModel.canManage.collectAsStateWithLifecycle()
    val creating by viewModel.creating.collectAsStateWithLifecycle()
    val createError by viewModel.createError.collectAsStateWithLifecycle()
    val created by viewModel.created.collectAsStateWithLifecycle()
    val cadence by viewModel.cadence.collectAsStateWithLifecycle()
    val savingCadence by viewModel.savingCadence.collectAsStateWithLifecycle()
    val cadenceError by viewModel.cadenceError.collectAsStateWithLifecycle()
    val locked by viewModel.locked.collectAsStateWithLifecycle()
    var showCreate by remember { mutableStateOf(false) }

    LaunchedEffect(eventId) { viewModel.load(eventId) }
    LaunchedEffect(created) { if (created) showCreate = false }
    // Switching to a calendar removes the manual form, as web does.
    LaunchedEffect(cadence) { if (cadence != SeasonCadences.MANUAL) showCreate = false }

    val current = seasons.filter { it.status !in TerminalStatuses }
    val past = seasons.filter { it.status in TerminalStatuses }

    if (showCreate) {
        CreateSeasonDialog(
            creating = creating,
            error = createError,
            onDismiss = {
                if (!creating) {
                    showCreate = false
                    viewModel.clearCreateError()
                }
            },
            onCreate = { name, opensAt, closesAt -> viewModel.createSeason(eventId, name, opensAt, closesAt) },
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.seasons)) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) }
                },
            )
        },
    ) { padding ->
        when {
            loading -> Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { CircularProgressIndicator() }
            error != null -> Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { Text(error!!, color = MaterialTheme.colorScheme.error) }
            else -> Column(Modifier.fillMaxSize().padding(padding)) {
                if (locked) {
                    Box(Modifier.fillMaxSize(), Alignment.Center) {
                        Text(stringResource(R.string.event_locked), color = MaterialTheme.colorScheme.outline)
                    }
                } else {
                    if (canManage) {
                        Card(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp)) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(stringResource(R.string.season_cadence_title), style = MaterialTheme.typography.titleMedium)
                                Text(
                                    stringResource(R.string.season_cadence_description),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    modifier = Modifier.testTag("cadence-picker"),
                                ) {
                                    SeasonCadences.ALL.forEach { choice ->
                                        FilterChip(
                                            selected = cadence == choice,
                                            onClick = { viewModel.chooseCadence(eventId, choice) },
                                            enabled = !savingCadence,
                                            label = { Text(cadenceLabel(choice)) },
                                            modifier = Modifier.testTag("cadence-$choice"),
                                        )
                                    }
                                }
                                cadenceError?.let {
                                    Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                                }
                                Text(
                                    cadenceHint(cadence),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        if (cadence == SeasonCadences.MANUAL && !showCreate) {
                            Button(
                                onClick = { viewModel.clearCreateError(); showCreate = true },
                                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp).testTag("start-new-season"),
                            ) { Text(stringResource(R.string.start_new_season)) }
                        }
                    }
                    if (seasons.isEmpty()) {
                        Box(Modifier.fillMaxSize(), Alignment.Center) { Text(stringResource(R.string.no_seasons), color = MaterialTheme.colorScheme.outline) }
                    } else {
                        LazyColumn(
                            contentPadding = PaddingValues(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxSize(),
                        ) {
                            if (current.isNotEmpty()) {
                                item { SectionLabel(stringResource(R.string.seasons)) }
                                items(current, key = { it.id }) { season -> SeasonRow(season, onSeasonClick) }
                            }
                            if (past.isNotEmpty()) {
                                item { SectionLabel(stringResource(R.string.past_seasons)) }
                                items(past, key = { it.id }) { season -> SeasonRow(season, onSeasonClick) }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** The server reads `01/02/2026` month-first or rejects it; accept only real ISO days. */
private val IsoDay = Regex("""\d{4}-\d{2}-\d{2}""")

/** Web's `maxLength`; the server's `name.length > 100` rejection. */
internal const val MaxSeasonNameLength = 100

internal fun isValidSeasonPeriod(opensAt: String, closesAt: String): Boolean {
    if (!IsoDay.matches(opensAt) || !IsoDay.matches(closesAt)) return false
    val opens = runCatching { LocalDate.parse(opensAt) }.getOrNull() ?: return false
    val closes = runCatching { LocalDate.parse(closesAt) }.getOrNull() ?: return false
    return closes.isAfter(opens)
}

internal fun canSubmitSeason(name: String, opensAt: String, closesAt: String): Boolean =
    name.trim().length in 1..MaxSeasonNameLength && isValidSeasonPeriod(opensAt, closesAt)

/** The organizer's "start a season" form — the Android entry point web has had since GH #923. */
@Composable
private fun CreateSeasonDialog(
    creating: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onCreate: (name: String, opensAt: String, closesAt: String) -> Unit,
) {
    var name by remember { mutableStateOf("") }
    var opensAt by remember { mutableStateOf("") }
    var closesAt by remember { mutableStateOf("") }
    val canSubmit = canSubmitSeason(name, opensAt, closesAt)

    AlertDialog(
        onDismissRequest = { if (!creating) onDismiss() },
        title = { Text(stringResource(R.string.start_new_season)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    stringResource(R.string.season_period_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(MaxSeasonNameLength) },
                    label = { Text(stringResource(R.string.season_name_label)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = opensAt,
                    onValueChange = { opensAt = it },
                    label = { Text(stringResource(R.string.registration_opens_at)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = closesAt,
                    onValueChange = { closesAt = it },
                    label = { Text(stringResource(R.string.registration_closes_at)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onCreate(name, opensAt, closesAt) },
                enabled = canSubmit && !creating,
            ) {
                Text(stringResource(if (creating) R.string.creating else R.string.create_season))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !creating) { Text(stringResource(R.string.cancel)) }
        },
    )
}

@Composable
private fun cadenceLabel(choice: String): String = when (choice) {
    SeasonCadences.MANUAL -> stringResource(R.string.season_cadence_manual)
    SeasonCadences.QUARTERLY -> stringResource(R.string.season_cadence_quarterly)
    SeasonCadences.YEARLY -> stringResource(R.string.season_cadence_yearly)
    SeasonCadences.LEAGUE -> stringResource(R.string.season_cadence_league)
    else -> choice
}

@Composable
private fun cadenceHint(choice: String): String = when (choice) {
    SeasonCadences.MANUAL -> stringResource(R.string.season_cadence_manual_hint)
    SeasonCadences.QUARTERLY -> stringResource(R.string.season_cadence_quarterly_hint)
    SeasonCadences.YEARLY -> stringResource(R.string.season_cadence_yearly_hint)
    SeasonCadences.LEAGUE -> stringResource(R.string.season_cadence_league_hint)
    else -> ""
}

@Composable
private fun SectionLabel(text: String) {
    Text(text, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
}

@Composable
private fun SeasonRow(season: SeasonSummary, onClick: (String) -> Unit) {
    Card(Modifier.fillMaxWidth().clickable { onClick(season.id) }) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(season.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            AssistChip(onClick = { onClick(season.id) }, label = { Text(statusLabel(season.status)) })
        }
    }
}

@Composable
private fun statusLabel(status: String): String = when (status) {
    "registration" -> stringResource(R.string.season_status_registration)
    "active" -> stringResource(R.string.season_status_active)
    "review" -> stringResource(R.string.season_status_review)
    "completed" -> stringResource(R.string.season_status_completed)
    "cancelled" -> stringResource(R.string.season_status_cancelled)
    else -> status
}
