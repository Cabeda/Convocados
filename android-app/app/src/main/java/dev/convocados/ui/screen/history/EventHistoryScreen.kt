package dev.convocados.ui.screen.history

import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.RestartAlt
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import dev.convocados.R
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.GameHistory
import dev.convocados.ui.screen.games.formatRelativeDate
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class EventHistoryViewModel @Inject constructor(private val api: ConvocadosApi) : ViewModel() {
    private val _history = MutableStateFlow<List<GameHistory>>(emptyList())
    val history: StateFlow<List<GameHistory>> = _history
    private val _loading = MutableStateFlow(true)
    val loading: StateFlow<Boolean> = _loading
    private val _hasMore = MutableStateFlow(false)
    val hasMore: StateFlow<Boolean> = _hasMore
    private var cursor: String? = null

    fun load(eventId: String) {
        viewModelScope.launch {
            _loading.value = true
            runCatching { api.fetchHistory(eventId) }.onSuccess {
                _history.value = it.data; _hasMore.value = it.hasMore; cursor = it.nextCursor
            }
            _loading.value = false
        }
    }

    fun loadMore(eventId: String) {
        val c = cursor ?: return
        viewModelScope.launch {
            runCatching { api.fetchHistory(eventId, c) }.onSuccess {
                _history.value = _history.value + it.data; _hasMore.value = it.hasMore; cursor = it.nextCursor
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EventHistoryScreen(
    eventId: String,
    onBack: () -> Unit,
    onHistoryClick: (String) -> Unit,
    viewModel: EventHistoryViewModel = hiltViewModel(),
    rerankViewModel: PlayerRerankViewModel = hiltViewModel(),
) {
    val history by viewModel.history.collectAsState()
    val loading by viewModel.loading.collectAsState()
    val hasMore by viewModel.hasMore.collectAsState()
    // The one eligibility answer; collecting it re-renders cards when the gate loads.
    val rerankEligible by rerankViewModel.eligible.collectAsStateWithLifecycle()
    LaunchedEffect(eventId) { viewModel.load(eventId); rerankViewModel.load(eventId) }

    val accent = MaterialTheme.colorScheme.primary
    Scaffold(containerColor = MaterialTheme.colorScheme.background) { padding ->
        if (loading) { Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { CircularProgressIndicator(color = accent) }; return@Scaffold }

        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(padding)) {
            item {
                Box(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                        .background(Brush.verticalGradient(listOf(accent.copy(alpha = 0.35f), MaterialTheme.colorScheme.surface)))
                        .padding(16.dp),
                ) {
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconButton(onClick = onBack, modifier = Modifier.size(36.dp)) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) }
                        }
                        Text(stringResource(R.string.game_history), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.ExtraBold)
                        Text(stringResource(R.string.history_subtitle), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            items(history, key = { it.id }) { h ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier.fillMaxWidth().clickable { onHistoryClick(h.id) },
                ) {
                    Column(Modifier.padding(14.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(formatRelativeDate(h.dateTime), color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                            if (h.status != "played") {
                                Box(Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.secondaryContainer).padding(horizontal = 8.dp, vertical = 3.dp)) {
                                    Text(h.status.replaceFirstChar { it.uppercase() }, color = MaterialTheme.colorScheme.onSecondaryContainer, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                        if (h.scoreOne != null && h.scoreTwo != null) {
                            Text(
                                "${h.teamOneName} ${h.scoreOne} \u2014 ${h.scoreTwo} ${h.teamTwoName}",
                                style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                        }
                        h.eloUpdates?.takeIf { it.isNotEmpty() }?.let { updates ->
                            Row(modifier = Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                updates.take(4).forEach { eu ->
                                    val rerankGames = rerankEligible[eu.name.lowercase()]
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text("${eu.name} ${if (eu.delta > 0) "+" else ""}${eu.delta}",
                                            color = if (eu.delta > 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                                            style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
                                        if (rerankGames != null) {
                                            IconButton(
                                                onClick = { rerankViewModel.open(eu.name, rerankGames) },
                                                modifier = Modifier.size(28.dp),
                                            ) {
                                                Icon(
                                                    Icons.Default.RestartAlt,
                                                    stringResource(if (rerankGames > 0) R.string.know_player_rerank_seed else R.string.know_player_reset_seed),
                                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    modifier = Modifier.size(14.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (hasMore) {
                item { TextButton(onClick = { viewModel.loadMore(eventId) }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.load_more)) } }
            }
        }
        PlayerRerankHost(rerankViewModel)
    }
}
