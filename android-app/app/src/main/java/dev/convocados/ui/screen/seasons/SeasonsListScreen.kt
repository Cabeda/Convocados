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

    fun load(eventId: String) {
        viewModelScope.launch {
            _loading.value = true
            _error.value = null
            runCatching { api.fetchSeasons(eventId) }
                .onSuccess { _seasons.value = it.seasons; _canManage.value = it.canManage }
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
}

private val TerminalStatuses = setOf("completed", "cancelled")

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
    var showCreate by remember { mutableStateOf(false) }

    LaunchedEffect(eventId) { viewModel.load(eventId) }
    LaunchedEffect(created) { if (created) showCreate = false }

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
                if (canManage) {
                    Button(
                        onClick = { viewModel.clearCreateError(); showCreate = true },
                        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp).testTag("start-new-season"),
                    ) { Text(stringResource(R.string.start_new_season)) }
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

/**
 * The server parses dates with `new Date(...)`, which reads slash-delimited or
 * unpadded input as a different day (or rejects it). Accept only strict ISO
 * calendar days so what the dialog shows is what the Season stores.
 */
private val IsoDay = Regex("""\d{4}-\d{2}-\d{2}""")

internal fun isValidSeasonPeriod(opensAt: String, closesAt: String): Boolean {
    if (!IsoDay.matches(opensAt) || !IsoDay.matches(closesAt)) return false
    val opens = runCatching { LocalDate.parse(opensAt) }.getOrNull() ?: return false
    val closes = runCatching { LocalDate.parse(closesAt) }.getOrNull() ?: return false
    return closes.isAfter(opens)
}

/** Matches web's `maxLength` and the server's `name.length > 100` rejection. */
internal const val MaxSeasonNameLength = 100

internal fun canSubmitSeason(name: String, opensAt: String, closesAt: String): Boolean =
    name.trim().let { it.isNotEmpty() && it.length <= MaxSeasonNameLength } &&
        isValidSeasonPeriod(opensAt, closesAt)

/**
 * The organizer's "start a season" form — the Android entry point to the Season
 * setup that web has had since GH #923. Registration dates are plain ISO days,
 * the same shape the Season edit form already sends.
 */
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
                if (error != null) {
                    Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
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
