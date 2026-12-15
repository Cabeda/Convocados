package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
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
import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.CrewCaptain
import dev.convocados.data.api.CrewProposal
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.data.api.CrewDraftInput
import dev.convocados.data.api.SeasonDetail
import dev.convocados.data.api.SeasonRankPayload
import dev.convocados.data.api.SeasonMemberCandidate
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class SeasonDetailViewModel @Inject constructor(
    private val api: ConvocadosApi,
) : ViewModel() {
    private val _season = MutableStateFlow<SeasonDetail?>(null)
    val season: StateFlow<SeasonDetail?> = _season
    /** Place, Tier and RP for every member (ungated); the table's stats come from the season's embedded leaderboard. */
    private val _rank = MutableStateFlow<SeasonRankPayload?>(null)
    val rank: StateFlow<SeasonRankPayload?> = _rank
    private val _canManage = MutableStateFlow(false)
    val canManage: StateFlow<Boolean> = _canManage
    private val _loading = MutableStateFlow(true)
    val loading: StateFlow<Boolean> = _loading
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message
    private val _crewDrafts = MutableStateFlow<List<CrewDraftInput>>(emptyList())
    val crewDrafts: StateFlow<List<CrewDraftInput>> = _crewDrafts
    /** Balance readout of the last recommendation, cleared with the drafts on save. */
    private val _recommendationSpread = MutableStateFlow<CrewRatingSpread?>(null)
    val recommendationSpread: StateFlow<CrewRatingSpread?> = _recommendationSpread
    private val _recommendationKept = MutableStateFlow<Int?>(null)
    val recommendationKept: StateFlow<Int?> = _recommendationKept
    private val _candidates = MutableStateFlow<List<SeasonMemberCandidate>>(emptyList())
    val candidates: StateFlow<List<SeasonMemberCandidate>> = _candidates
    private val _proposals = MutableStateFlow<List<CrewProposal>>(emptyList())
    val proposals: StateFlow<List<CrewProposal>> = _proposals
    private val _proposalCandidates = MutableStateFlow<List<CrewProposalCandidate>>(emptyList())
    val proposalCandidates: StateFlow<List<CrewProposalCandidate>> = _proposalCandidates
    private val _canPropose = MutableStateFlow(false)
    val canPropose: StateFlow<Boolean> = _canPropose
    private val _canReview = MutableStateFlow(false)
    val canReview: StateFlow<Boolean> = _canReview
    private val _proposerMembershipId = MutableStateFlow<String?>(null)
    val proposerMembershipId: StateFlow<String?> = _proposerMembershipId
    private val _captainOf = MutableStateFlow<CrewCaptain?>(null)
    val captainOf: StateFlow<CrewCaptain?> = _captainOf
    private val _crewChangeSent = MutableStateFlow(false)
    val crewChangeSent: StateFlow<Boolean> = _crewChangeSent

    fun load(eventId: String, seasonId: String) {
        viewModelScope.launch {
            _loading.value = true
            _crewChangeSent.value = false
            runCatching { api.fetchEvent(eventId) }.onSuccess { _canManage.value = it.isAdmin }
            runCatching { api.fetchSeasonDetail(eventId, seasonId) }
                .onSuccess { _season.value = it.season }
                .onFailure { _message.value = if (it is ApiException && it.code == 403) null else it.message }
            runCatching { api.fetchSeasonRank(eventId, seasonId) }.onSuccess { _rank.value = it }
            loadProposals(eventId, seasonId)
            _loading.value = false
        }
    }

    private var tableJob: Job? = null

    /**
     * The 15 s refresh while the screen is resumed: refetches the season (its embedded leaderboard) and its ranks only,
     * with no spinner, no error toast and no reload of the crew proposals. A tick that lands while the last is in
     * flight is dropped, and a failure keeps the last good table.
     */
    fun refreshTable(eventId: String, seasonId: String) {
        if (tableJob?.isActive == true) return
        tableJob = viewModelScope.launch {
            runCatching { api.fetchSeasonDetail(eventId, seasonId) }.onSuccess { _season.value = it.season }
            runCatching { api.fetchSeasonRank(eventId, seasonId) }.onSuccess { _rank.value = it }
        }
    }

    private fun action(eventId: String, seasonId: String, block: suspend () -> Unit) {
        viewModelScope.launch {
            _busy.value = true
            runCatching { block() }.onSuccess { load(eventId, seasonId) }.onFailure { _message.value = it.message }
            _busy.value = false
        }
    }

    fun join(eventId: String, seasonId: String, eventPlayerId: String) =
        action(eventId, seasonId) { api.joinSeason(eventId, seasonId, eventPlayerId) }

    fun leave(eventId: String, seasonId: String) =
        action(eventId, seasonId) { api.leaveSeason(eventId, seasonId) }

    fun activate(eventId: String, seasonId: String) = action(eventId, seasonId) { api.activateSeason(eventId, seasonId) }
    fun complete(eventId: String, seasonId: String) = action(eventId, seasonId) { api.completeSeason(eventId, seasonId) }
    fun cancel(eventId: String, seasonId: String, reason: String?) = action(eventId, seasonId) { api.cancelSeason(eventId, seasonId, reason) }
    fun reopen(eventId: String, seasonId: String) = action(eventId, seasonId) { api.reopenSeason(eventId, seasonId) }

    fun bulkEnroll(eventId: String, seasonId: String) = action(eventId, seasonId) { api.bulkAddSeasonMembers(eventId, seasonId) }

    fun updateDetails(eventId: String, seasonId: String, name: String, opensAt: String, closesAt: String) =
        action(eventId, seasonId) { api.updateSeasonDetails(eventId, seasonId, name, opensAt, closesAt) }

    fun recommendCrews(eventId: String, seasonId: String, crewCount: Int) {
        viewModelScope.launch {
            _busy.value = true
            runCatching { api.recommendCrews(eventId, seasonId, crewCount) }
                .onSuccess {
                    // Only the draft (id/name/memberships) is saved back; the
                    // kept count and member ratings stay display-only hints.
                    _crewDrafts.value = it.crews.map { crew -> CrewDraftInput(crew.id, crew.name, crew.membershipIds) }
                    _recommendationSpread.value = recommendedCrewsSpread(it.crews)
                    _recommendationKept.value = recommendedCrewsKept(it.crews)
                }
                .onFailure { _message.value = it.message }
            _busy.value = false
        }
    }

    fun saveCrews(eventId: String, seasonId: String) {
        viewModelScope.launch {
            _busy.value = true
            runCatching { api.saveCrews(eventId, seasonId, _crewDrafts.value) }
                .onSuccess {
                    _crewDrafts.value = emptyList()
                    _recommendationSpread.value = null
                    _recommendationKept.value = null
                    load(eventId, seasonId)
                }
                .onFailure { _message.value = it.message }
            _busy.value = false
        }
    }

    fun loadCandidates(eventId: String, seasonId: String) {
        viewModelScope.launch {
            runCatching { api.fetchSeasonCandidates(eventId, seasonId) }
                .onSuccess { _candidates.value = it.candidates }
                .onFailure { _message.value = it.message }
        }
    }

    fun addMember(eventId: String, seasonId: String, eventPlayerId: String) =
        action(eventId, seasonId) { api.addSeasonMember(eventId, seasonId, eventPlayerId) }

    fun removeMember(eventId: String, seasonId: String, membershipId: String) =
        action(eventId, seasonId) { api.removeSeasonMember(eventId, seasonId, membershipId) }

    private suspend fun loadProposals(eventId: String, seasonId: String) {
        val response = runCatching { api.fetchCrewProposals(eventId, seasonId) }.getOrNull() ?: return
        _proposals.value = response.proposals
        _canPropose.value = response.canPropose
        _canReview.value = response.canReview
        _proposerMembershipId.value = response.proposerMembershipId
        _captainOf.value = response.captainOf
        // Web merges the viewer's co-play counts into the candidates (#2259);
        // a failed co-players fetch just leaves the hint off, never blocks the panel.
        val coPlayers = if (response.canPropose) {
            runCatching { api.fetchCoPlayers() }.getOrNull()?.players.orEmpty()
        } else {
            emptyList()
        }
        _proposalCandidates.value = withCoPlayCounts(response.candidates, coPlayers)
    }

    fun submitCrewChange(eventId: String, seasonId: String, action: String, targetCrewId: String, membershipIds: List<String>) {
        viewModelScope.launch {
            _busy.value = true
            runCatching { api.submitCrewChange(eventId, seasonId, action, targetCrewId, membershipIds) }
                .onSuccess {
                    _crewChangeSent.value = true
                    loadProposals(eventId, seasonId)
                }
                .onFailure { _message.value = it.message }
            _busy.value = false
        }
    }

    fun submitProposal(eventId: String, seasonId: String, name: String, membershipIds: List<String>) {
        viewModelScope.launch {
            _busy.value = true
            runCatching { api.submitCrewProposal(eventId, seasonId, name, membershipIds) }
                .onSuccess { loadProposals(eventId, seasonId) }
                .onFailure { _message.value = it.message }
            _busy.value = false
        }
    }

    fun decideProposal(eventId: String, seasonId: String, proposalId: String, decision: String, rejectionReason: String? = null) {
        viewModelScope.launch {
            _busy.value = true
            runCatching { api.decideCrewProposal(eventId, seasonId, proposalId, decision, rejectionReason) }
                .onSuccess { load(eventId, seasonId) }
                .onFailure { _message.value = it.message }
            _busy.value = false
        }
    }

    fun clearMessage() { _message.value = null }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SeasonDetailScreen(
    eventId: String,
    seasonId: String,
    onBack: () -> Unit,
    viewModel: SeasonDetailViewModel = hiltViewModel(),
) {
    val season by viewModel.season.collectAsStateWithLifecycle()
    val seasonRank by viewModel.rank.collectAsStateWithLifecycle()
    val canManage by viewModel.canManage.collectAsStateWithLifecycle()
    val crewDrafts by viewModel.crewDrafts.collectAsStateWithLifecycle()
    val recommendationSpread by viewModel.recommendationSpread.collectAsStateWithLifecycle()
    val recommendationKept by viewModel.recommendationKept.collectAsStateWithLifecycle()
    val candidates by viewModel.candidates.collectAsStateWithLifecycle()
    var showAdd by remember { mutableStateOf(false) }
    var crewCount by remember { mutableIntStateOf(2) }
    var showEdit by remember { mutableStateOf(false) }
    var editName by remember { mutableStateOf("") }
    var editOpens by remember { mutableStateOf("") }
    var editCloses by remember { mutableStateOf("") }
    val proposals by viewModel.proposals.collectAsStateWithLifecycle()
    val proposalCandidates by viewModel.proposalCandidates.collectAsStateWithLifecycle()
    val canPropose by viewModel.canPropose.collectAsStateWithLifecycle()
    val canReview by viewModel.canReview.collectAsStateWithLifecycle()
    val captainOf by viewModel.captainOf.collectAsStateWithLifecycle()
    val crewChangeSent by viewModel.crewChangeSent.collectAsStateWithLifecycle()
    var showPropose by remember { mutableStateOf(false) }
    var proposalName by remember { mutableStateOf("") }
    val selectedMembers = remember { mutableStateListOf<String>() }
    val showProposals = canPropose || canReview || proposals.isNotEmpty()
    var rejectingId by remember { mutableStateOf<String?>(null) }
    var rejectionReason by remember { mutableStateOf("") }
    var standingsTab by rememberSaveable { mutableIntStateOf(0) }
    val loading by viewModel.loading.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(eventId, seasonId) { viewModel.load(eventId, seasonId) }
    // A running Season's table follows the games: refetch it every ~15 s while this screen is resumed.
    PollWhileResumed(enabled = season?.status == "active" || season?.status == "review") { viewModel.refreshTable(eventId, seasonId) }
    LaunchedEffect(message) {
        message?.let { snackbarHostState.showSnackbar(it); viewModel.clearMessage() }
    }

    if (showPropose) {
        AlertDialog(
            onDismissRequest = { showPropose = false },
            title = { Text(stringResource(R.string.propose_crew)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.propose_crew_description), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedTextField(
                        value = proposalName,
                        onValueChange = { proposalName = it },
                        label = { Text(stringResource(R.string.crew_proposal_name)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(stringResource(R.string.select_crew_members), style = MaterialTheme.typography.labelMedium)
                    LazyColumn(Modifier.heightIn(max = 240.dp)) {
                        items(proposalCandidates, key = { it.membershipId ?: it.userId ?: it.name }) { candidate ->
                            val id = candidate.membershipId
                            CrewProposalCandidateRow(
                                candidate = candidate,
                                checked = id != null && selectedMembers.contains(id),
                                onCheckedChange = { checked ->
                                    if (id == null) return@CrewProposalCandidateRow
                                    if (checked) { if (selectedMembers.size < 5) selectedMembers.add(id) }
                                    else selectedMembers.remove(id)
                                },
                            )
                        }
                    }
                    // The selected Crew's average, only when the server sent ratings (admins).
                    selectedCrewAverageRating(proposalCandidates, selectedMembers)?.let { average ->
                        AssistChip(onClick = {}, label = { Text(stringResource(R.string.season_crew_elo, average)) })
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.submitProposal(eventId, seasonId, proposalName.trim(), selectedMembers.toList())
                        showPropose = false
                    },
                    enabled = !busy && proposalName.isNotBlank() && selectedMembers.size in 3..5,
                ) { Text(stringResource(R.string.submit_crew_proposal)) }
            },
            dismissButton = { TextButton(onClick = { showPropose = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    if (rejectingId != null) {
        AlertDialog(
            onDismissRequest = { rejectingId = null; rejectionReason = "" },
            title = { Text(stringResource(R.string.reject_proposal)) },
            text = {
                OutlinedTextField(
                    value = rejectionReason,
                    onValueChange = { rejectionReason = it },
                    label = { Text(stringResource(R.string.rejection_reason)) },
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val id = rejectingId ?: return@TextButton
                    viewModel.decideProposal(eventId, seasonId, id, "reject", rejectionReason.trim().ifBlank { null })
                    rejectingId = null; rejectionReason = ""
                }) { Text(stringResource(R.string.reject_proposal)) }
            },
            dismissButton = { TextButton(onClick = { rejectingId = null; rejectionReason = "" }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    if (showAdd) {
        AlertDialog(
            onDismissRequest = { showAdd = false },
            title = { Text(stringResource(R.string.season_add_player)) },
            text = {
                LazyColumn(Modifier.heightIn(max = 320.dp)) {
                    items(candidates, key = { it.eventPlayerId }) { candidate ->
                        Text(
                            candidate.name,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { viewModel.addMember(eventId, seasonId, candidate.eventPlayerId); showAdd = false }
                                .padding(vertical = 10.dp),
                        )
                    }
                }
            },
            confirmButton = { TextButton(onClick = { showAdd = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    if (showEdit) {
        AlertDialog(
            onDismissRequest = { showEdit = false },
            title = { Text(stringResource(R.string.season_edit_details)) },
            text = {
                Column {
                    OutlinedTextField(value = editName, onValueChange = { editName = it }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(value = editOpens, onValueChange = { editOpens = it }, label = { Text("Opens (YYYY-MM-DD)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(value = editCloses, onValueChange = { editCloses = it }, label = { Text("Closes (YYYY-MM-DD)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                TextButton(onClick = { viewModel.updateDetails(eventId, seasonId, editName, editOpens, editCloses); showEdit = false }) { Text(stringResource(R.string.save)) }
            },
            dismissButton = { TextButton(onClick = { showEdit = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text(season?.name ?: stringResource(R.string.seasons)) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) } },
            )
        },
    ) { padding ->
        val s = season
        when {
            loading -> Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { CircularProgressIndicator() }
            s == null -> Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { Text(stringResource(R.string.no_seasons), color = MaterialTheme.colorScheme.outline) }
            else -> LazyColumn(
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.fillMaxSize().padding(padding),
            ) {
                item {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(s.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                        AssistChip(onClick = {}, label = { Text(s.status) })
                    }
                }

                // Membership
                if (s.status == "registration" && s.viewerEventPlayerId != null) {
                    item {
                        val isMember = s.viewerMembership?.status == "active"
                        Button(
                            onClick = { if (isMember) viewModel.leave(eventId, seasonId) else viewModel.join(eventId, seasonId, s.viewerEventPlayerId) },
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text(stringResource(if (isMember) R.string.season_leave else R.string.season_join)) }
                    }
                }

                // Season standings (ADR 0058): Player and Crew tabs over the same tables.
                val playerTable = buildSeasonTable(seasonRank, s.leaderboard)
                val crews = s.leaderboard?.crews ?: emptyList()
                val showPlayers = playerTable.rows.isNotEmpty() && s.status != "registration"
                if (showPlayers || crews.isNotEmpty()) {
                    item {
                        SeasonStandingsSection(
                            playerTable = playerTable,
                            showPlayers = showPlayers,
                            crews = crews,
                            youName = seasonRank?.youName,
                            selectedTab = standingsTab,
                            onTabSelected = { standingsTab = it },
                            ruleVersion = s.leaderboard?.ruleVersion,
                        )
                    }
                }

                // Crews (members)
                if (s.crews.isNotEmpty()) {
                    item { Text(stringResource(R.string.crews), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
                    items(s.crews) { crew ->
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(14.dp)) {
                                Text(crew.name, fontWeight = FontWeight.Bold)
                                Text(crew.members.joinToString(", ") { it.name }, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                                crew.captainName?.let {
                                    Text(stringResource(R.string.crew_captain, it), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                                }
                            }
                        }
                    }
                }

                // Captain add/drop form (#1553). Only a participant who captains
                // a crew in this Season receives `captainOf`; everyone else sees
                // the screen unchanged.
                if (captainOf != null) {
                    item {
                        CaptainCrewToolsSection(
                            captain = captainOf,
                            candidates = proposalCandidates,
                            busy = busy,
                            submitted = crewChangeSent,
                            onSubmit = { action, membershipId ->
                                captainOf?.let { captain ->
                                    viewModel.submitCrewChange(eventId, seasonId, action, captain.crewId, listOf(membershipId))
                                }
                            },
                        )
                    }
                }

                // Members
                if (s.activeMembers.isNotEmpty()) {
                    item { Text(stringResource(R.string.season_members), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
                    items(s.activeMembers, key = { it.membershipId }) { member ->
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(member.name, modifier = Modifier.weight(1f))
                            if (canManage && s.status != "completed" && s.status != "cancelled") {
                                IconButton(onClick = { viewModel.removeMember(eventId, seasonId, member.membershipId) }, enabled = !busy) {
                                    Icon(Icons.Default.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(20.dp))
                                }
                            }
                        }
                    }
                }

                // Crew proposals (web parity, GH #923)
                if (showProposals && s.status == "registration") {
                    item { Text(stringResource(R.string.crew_proposals), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }

                    if ((canReview || proposals.any { it.awaitingMyAcceptance }) && proposals.any { it.status == "pending" }) {
                        item { Text(stringResource(R.string.crew_proposal_review_queue), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary) }
                        items(proposals.filter { it.status == "pending" }, key = { it.id }) { proposal ->
                            PendingCrewProposalCard(
                                proposal = proposal,
                                canReview = canReview,
                                busy = busy,
                                onDecide = { decision -> viewModel.decideProposal(eventId, seasonId, proposal.id, decision) },
                                onReject = { rejectingId = proposal.id },
                            )
                        }
                    }

                    if (proposals.isNotEmpty()) {
                        item { Text(stringResource(R.string.your_crew_proposals), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary) }
                        items(proposals, key = { it.id }) { proposal ->
                            Card(Modifier.fillMaxWidth()) {
                                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(proposal.name, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                        AssistChip(onClick = {}, label = { Text(statusLabel(proposal.status)) })
                                    }
                                    Text(stringResource(R.string.proposal_proposed_by, proposal.proposerName), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text(proposal.memberNames.joinToString(", "), style = MaterialTheme.typography.bodySmall)
                                    proposal.rejectionReason?.takeIf { it.isNotBlank() }?.let {
                                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                                    }
                                }
                            }
                        }
                    }

                    if (canPropose && proposalCandidates.isNotEmpty()) {
                        item {
                            OutlinedButton(onClick = { selectedMembers.clear(); proposalName = ""; showPropose = true }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                                Text(stringResource(R.string.propose_crew))
                            }
                        }
                    }
                }

                // Admin setup (registration only)
                if (canManage && s.status == "registration") {
                    item { Text(stringResource(R.string.season_manage), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = { viewModel.bulkEnroll(eventId, seasonId) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                                Text(stringResource(R.string.season_enroll_recent))
                            }
                            OutlinedButton(onClick = { viewModel.loadCandidates(eventId, seasonId); showAdd = true }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                                Text(stringResource(R.string.season_add_player))
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(stringResource(R.string.crews) + ": $crewCount", modifier = Modifier.weight(1f))
                                OutlinedButton(onClick = { if (crewCount > 2) crewCount-- }, enabled = !busy) { Text("\u2212") }
                                Spacer(Modifier.width(8.dp))
                                OutlinedButton(onClick = { crewCount++ }, enabled = !busy) { Text("+") }
                            }
                            Button(onClick = { viewModel.recommendCrews(eventId, seasonId, crewCount) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                                Text(stringResource(R.string.season_recommend_crews))
                            }
                            crewDrafts.forEach { draft ->
                                Text("${draft.name} \u00B7 ${draft.membershipIds.size}", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                            }
                            if (crewDrafts.isNotEmpty()) {
                                recommendationSpread?.let { spread ->
                                    Text(
                                        stringResource(
                                            R.string.season_crew_balance_summary,
                                            spread.strongest,
                                            spread.weakest,
                                            spread.spread,
                                        ),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.testTag("season-crew-balance"),
                                    )
                                }
                                recommendationKept?.let { kept ->
                                    Text(
                                        stringResource(R.string.season_crew_recommendation_kept, kept),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.testTag("season-crew-kept"),
                                    )
                                }
                            }
                            if (crewDrafts.isNotEmpty()) {
                                Button(onClick = { viewModel.saveCrews(eventId, seasonId) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                                    Text(stringResource(R.string.season_save_crews))
                                }
                            }
                            OutlinedButton(
                                onClick = {
                                    editName = s.name
                                    editOpens = s.registrationOpensAt.take(10)
                                    editCloses = s.registrationClosesAt.take(10)
                                    showEdit = true
                                },
                                enabled = !busy,
                                modifier = Modifier.fillMaxWidth(),
                            ) { Text(stringResource(R.string.season_edit_details)) }
                        }
                    }
                }

                // Admin lifecycle
                if (canManage) {
                    item { Text(stringResource(R.string.season_manage), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            when (s.status) {
                                "registration" -> Button(onClick = { viewModel.activate(eventId, seasonId) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.season_activate)) }
                                "active", "review" -> Button(onClick = { viewModel.complete(eventId, seasonId) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.season_complete)) }
                                "completed" -> Button(onClick = { viewModel.reopen(eventId, seasonId) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.season_reopen)) }
                            }
                            if (s.status != "completed" && s.status != "cancelled") {
                                OutlinedButton(onClick = { viewModel.cancel(eventId, seasonId, null) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.season_cancel), color = MaterialTheme.colorScheme.error) }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun statusLabel(status: String): String = when (status) {
    "approved" -> stringResource(R.string.proposal_status_approved)
    "rejected" -> stringResource(R.string.proposal_status_rejected)
    else -> stringResource(R.string.proposal_status_pending)
}

/**
 * One selectable proposal candidate: name plus the co-play hint when the
 * viewer has played with this person. Raw ratings are never shown here.
 */
@Composable
internal fun CrewProposalCandidateRow(
    candidate: CrewProposalCandidate,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = candidate.membershipId != null,
        )
        val label = if (candidate.coPlayCount > 0) {
            "${candidate.name} · ${stringResource(R.string.season_games_together, candidate.coPlayCount)}"
        } else {
            candidate.name
        }
        Text(label, modifier = Modifier.weight(1f))
    }
}

/**
 * One pending proposal in the review queue. A captain nomination is answered by its
 * nominee (Accept), never approved by a reviewer (#1442).
 */
@Composable
internal fun PendingCrewProposalCard(
    proposal: CrewProposal,
    canReview: Boolean,
    busy: Boolean,
    onDecide: (decision: String) -> Unit,
    onReject: () -> Unit,
) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (proposal.captainNomination) {
                        stringResource(R.string.captain_nomination, proposal.targetCrewName ?: proposal.name)
                    } else {
                        proposal.name
                    },
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                AssistChip(onClick = {}, label = { Text(stringResource(R.string.proposal_status_pending)) })
            }
            Text(proposal.memberNames.joinToString(", "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (proposal.awaitingMyAcceptance) {
                    Button(onClick = { onDecide("accept") }, enabled = !busy) { Text(stringResource(R.string.accept_captaincy)) }
                }
                if (canReview && !proposal.captainNomination) {
                    Button(onClick = { onDecide("approve") }, enabled = !busy) { Text(stringResource(R.string.approve_proposal)) }
                }
                if (canReview) {
                    OutlinedButton(onClick = onReject, enabled = !busy) { Text(stringResource(R.string.reject_proposal)) }
                }
            }
        }
    }
}

private data class CrewChangeTarget(val membershipId: String, val name: String)

/**
 * The captain's add/drop form (#1553, parity with the web panel from #1442).
 * A null captain renders nothing, so a non-captain sees the screen unchanged.
 */
@Composable
internal fun CaptainCrewToolsSection(
    captain: CrewCaptain?,
    candidates: List<CrewProposalCandidate>,
    busy: Boolean,
    submitted: Boolean,
    onSubmit: (action: String, membershipId: String) -> Unit,
) {
    if (captain == null) return
    CaptainCrewToolsCard(captain, candidates, busy, submitted, onSubmit)
}

@Composable
internal fun CaptainCrewToolsCard(
    captain: CrewCaptain,
    candidates: List<CrewProposalCandidate>,
    busy: Boolean,
    submitted: Boolean,
    onSubmit: (action: String, membershipId: String) -> Unit,
) {
    val addable = candidates.mapNotNull { candidate ->
        candidate.membershipId?.takeIf { it.isNotBlank() }?.let { CrewChangeTarget(it, candidate.name) }
    }
    val removable = captain.members.map { CrewChangeTarget(it.membershipId, it.name) }
    val options = (addable + removable).distinctBy { it.membershipId }
    var selectedId by remember(captain.crewId) { mutableStateOf<String?>(null) }
    var expanded by remember { mutableStateOf(false) }
    val selected = options.firstOrNull { it.membershipId == selectedId }
    val canAdd = selected != null && addable.any { it.membershipId == selected.membershipId }
    val canRemove = selected != null && removable.any { it.membershipId == selected.membershipId }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(R.string.captain_tools),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
            Text(
                stringResource(R.string.captain_tools_for, captain.crewName),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Box {
                OutlinedButton(
                    onClick = { expanded = true },
                    enabled = !busy && options.isNotEmpty(),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(selected?.name ?: stringResource(R.string.captain_select_player))
                }
                DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                    options.forEach { option ->
                        DropdownMenuItem(
                            text = { Text(option.name) },
                            onClick = {
                                selectedId = option.membershipId
                                expanded = false
                            },
                        )
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { selected?.let { onSubmit("add", it.membershipId) } },
                    enabled = !busy && canAdd,
                    modifier = Modifier.weight(1f),
                ) { Text(stringResource(R.string.captain_add_player)) }
                OutlinedButton(
                    onClick = { selected?.let { onSubmit("remove", it.membershipId) } },
                    enabled = !busy && canRemove,
                    modifier = Modifier.weight(1f),
                ) { Text(stringResource(R.string.captain_remove_player)) }
            }
            if (submitted) {
                Text(
                    stringResource(R.string.captain_change_submitted),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
}
