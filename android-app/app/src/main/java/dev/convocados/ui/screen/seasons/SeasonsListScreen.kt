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
    private val _seasonCadence = MutableStateFlow(SeasonCadenceChoice.Manual)
    val seasonCadence: StateFlow<SeasonCadenceChoice> = _seasonCadence
    private val _locked = MutableStateFlow(false)
    val locked: StateFlow<Boolean> = _locked
    private val _savingCadence = MutableStateFlow(false)
    val savingCadence: StateFlow<Boolean> = _savingCadence
    private val _cadenceError = MutableStateFlow<String?>(null)
    val cadenceError: StateFlow<String?> = _cadenceError

    fun load(eventId: String) {
        viewModelScope.launch {
            _loading.value = true
            _error.value = null
            runCatching { api.fetchSeasons(eventId) }
                .onSuccess {
                    _seasons.value = it.seasons
                    _canManage.value = it.canManage
                    _seasonCadence.value = SeasonCadenceChoice.fromWire(it.seasonCadence)
                    _locked.value = it.locked
                }
                .onFailure { _error.value = it.message }
            _loading.value = false
        }
    }

    /**
     * Pick a Season calendar (ADR 0059, #2249). Manual is the reverse operation:
     * PUT `null` turns the cadence off and leaves existing Seasons untouched.
     * A failure keeps the previous choice so the organizer can retry another one.
     */
    fun setSeasonCadence(eventId: String, choice: SeasonCadenceChoice) {
        if (_savingCadence.value || choice == _seasonCadence.value) return
        viewModelScope.launch {
            _savingCadence.value = true
            _cadenceError.value = null
            var succeeded = false
            runCatching { api.setSeasonCadence(eventId, choice.wireValue()) }
                .onSuccess {
                    succeeded = true
                    _seasonCadence.value = choice
                }
                .onFailure { _cadenceError.value = it.message }
            _savingCadence.value = false
            if (succeeded) load(eventId)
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
}

private val TerminalStatuses = setOf("completed", "cancelled")

/** The four Season-calendar choices (ADR 0059); Manual is the server's `null`. */
internal enum class SeasonCadenceChoice {
    Manual,
    Quarterly,
    Yearly,
    PortugueseLeague,
    ;

    fun wireValue(): String? = when (this) {
        Manual -> null
        Quarterly -> "quarterly"
        Yearly -> "yearly"
        PortugueseLeague -> "portuguese-league"
    }

    companion object {
        /** Null or an unknown wire value (an older/newer server) reads as Manual, like web's `?? "manual"`. */
        fun fromWire(value: String?): SeasonCadenceChoice = when (value) {
            "quarterly" -> Quarterly
            "yearly" -> Yearly
            "portuguese-league" -> PortugueseLeague
            else -> Manual
        }

        val choices: List<SeasonCadenceChoice> =
            listOf(SeasonCadenceChoice.Manual, SeasonCadenceChoice.Quarterly, SeasonCadenceChoice.Yearly, SeasonCadenceChoice.PortugueseLeague)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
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
    val seasonCadence by viewModel.seasonCadence.collectAsStateWithLifecycle()
    val locked by viewModel.locked.collectAsStateWithLifecycle()
    val savingCadence by viewModel.savingCadence.collectAsStateWithLifecycle()
    val cadenceError by viewModel.cadenceError.collectAsStateWithLifecycle()
    var showCreate by remember { mutableStateOf(false) }

    LaunchedEffect(eventId) { viewModel.load(eventId) }
    LaunchedEffect(created) { if (created) showCreate = false }
    // Web parity: picking a calendar closes the manual create form.
    LaunchedEffect(seasonCadence) { if (seasonCadence != SeasonCadenceChoice.Manual) showCreate = false }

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
                    Box(Modifier.fillMaxSize().padding(16.dp), Alignment.Center) {
                        Text(stringResource(R.string.password_protected), color = MaterialTheme.colorScheme.outline)
                    }
                } else {
                    if (canManage) {
                        SeasonCadencePicker(
                            selected = seasonCadence,
                            saving = savingCadence,
                            error = cadenceError,
                            onPick = { viewModel.setSeasonCadence(eventId, it) },
                        )
                        if (seasonCadence == SeasonCadenceChoice.Manual) {
                            Button(
                                onClick = { viewModel.clearCreateError(); showCreate = true },
                                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp).testTag("start-new-season"),
                            ) { Text(stringResource(R.string.start_new_season)) }
                        }
                    }
                    if (seasons.isEmpty()) {
                        Box(Modifier.weight(1f).fillMaxWidth(), Alignment.Center) { Text(stringResource(R.string.no_seasons), color = MaterialTheme.colorScheme.outline) }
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

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
private fun SeasonCadencePicker(
    selected: SeasonCadenceChoice,
    saving: Boolean,
    error: String?,
    onPick: (SeasonCadenceChoice) -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp).testTag("season-cadence-picker"),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.season_cadence_title), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(
                stringResource(R.string.season_cadence_description),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SeasonCadenceChoice.choices.forEach { choice ->
                    FilterChip(
                        selected = choice == selected,
                        onClick = { onPick(choice) },
                        enabled = !saving,
                        label = { Text(stringResource(choice.labelRes())) },
                        modifier = Modifier.testTag("season-cadence-${choice.tag()}"),
                    )
                }
            }
            if (saving) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(Modifier.size(16.dp))
                }
            }
            error?.let {
                Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.testTag("season-cadence-error"))
            }
            Text(
                stringResource(selected.hintRes()),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private fun SeasonCadenceChoice.tag(): String = when (this) {
    SeasonCadenceChoice.Manual -> "manual"
    SeasonCadenceChoice.Quarterly -> "quarterly"
    SeasonCadenceChoice.Yearly -> "yearly"
    SeasonCadenceChoice.PortugueseLeague -> "portuguese-league"
}

private fun SeasonCadenceChoice.labelRes(): Int = when (this) {
    SeasonCadenceChoice.Manual -> R.string.season_cadence_manual
    SeasonCadenceChoice.Quarterly -> R.string.season_cadence_quarterly
    SeasonCadenceChoice.Yearly -> R.string.season_cadence_yearly
    SeasonCadenceChoice.PortugueseLeague -> R.string.season_cadence_league
}

private fun SeasonCadenceChoice.hintRes(): Int = when (this) {
    SeasonCadenceChoice.Manual -> R.string.season_cadence_manual_hint
    SeasonCadenceChoice.Quarterly -> R.string.season_cadence_quarterly_hint
    SeasonCadenceChoice.Yearly -> R.string.season_cadence_yearly_hint
    SeasonCadenceChoice.PortugueseLeague -> R.string.season_cadence_league_hint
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
