package dev.convocados.ui.screen.rankings

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.SportsSoccer
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import coil3.compose.SubcomposeAsyncImage
import dev.convocados.R
import dev.convocados.data.api.KnowPlayerNext
import kotlinx.coroutines.launch

/** Drag distance (dp) before a swipe commits; below it the card springs back. */
private val SwipeThreshold = 90.dp

private fun initials(name: String): String =
    name.split(Regex("\\s+")).filter { it.isNotEmpty() }.take(2)
        .joinToString("") { it.first().uppercaseChar().toString() }
        .ifEmpty { "?" }

@Composable
private fun PlayerCardFace(name: String, imageUrl: String?, modifier: Modifier = Modifier) {
    Card(
        modifier = modifier,
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(
            modifier = Modifier.fillMaxSize().padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Box(
                modifier = Modifier.size(76.dp).clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                if (imageUrl != null) {
                    SubcomposeAsyncImage(
                        model = imageUrl,
                        contentDescription = name,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                        loading = { PlayerInitials(name) },
                        error = { PlayerInitials(name) },
                    )
                } else {
                    PlayerInitials(name)
                }
            }
            Text(
                name,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(top = 10.dp),
            )
        }
    }
}

@Composable
private fun PlayerInitials(name: String) {
    Box(contentAlignment = Alignment.Center) {
        Text(
            initials(name),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
    }
}

@Composable
private fun SwipeBadge(label: String, alphaFraction: Float, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .alpha(alphaFraction.coerceIn(0f, 1f))
            .border(2.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(8.dp))
            .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.85f), RoundedCornerShape(8.dp))
            .padding(horizontal = 8.dp, vertical = 2.dp),
    ) {
        Text(
            label.uppercase(),
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.ExtraBold,
            color = MaterialTheme.colorScheme.primary,
        )
    }
}

/**
 * The participant-facing card around [KnowPlayerDeck] — web `KnowPlayerCard`:
 * the event-page card and the post-add offer render this, while the Rankings
 * dialog keeps its own empty-state wording. Renders nothing for a pair that
 * never loaded (signed-out / ineligible / ratings off) or when nothing is
 * pending, unless [showEmptyState] asks it to say so; after the last pair is
 * answered informatively ([answered]) it shows the thanks instead.
 */
@Composable
fun KnowPlayerCardSection(
    next: KnowPlayerNext?,
    busy: Boolean,
    answered: Boolean,
    showEmptyState: Boolean = false,
    modifier: Modifier = Modifier,
    onAnswer: (String) -> Unit,
) {
    if (next == null) {
        if (showEmptyState) {
            Box(modifier.padding(top = 12.dp)) { CircularProgressIndicator() }
        }
        return
    }
    val usable = !next.done && next.candidateName != null && next.anchorName != null
    if (!usable) {
        if (answered) {
            Card(modifier = modifier.fillMaxWidth().padding(top = 12.dp).testTag("know_player_done")) {
                Row(
                    modifier = Modifier.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Text(
                        stringResource(R.string.know_player_done),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        } else if (showEmptyState) {
            Text(
                stringResource(R.string.know_player_all_done),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
                modifier = modifier.padding(top = 12.dp),
            )
        }
        return
    }
    Card(modifier = modifier.fillMaxWidth().padding(top = 12.dp).testTag("know_player_card")) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(Icons.Filled.SportsSoccer, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                Text(
                    stringResource(R.string.know_player_title, next.candidateName.orEmpty()),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                )
            }
            Text(
                stringResource(R.string.know_player_hint),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
            KnowPlayerDeck(next, busy, onAnswer)
        }
    }
}

/**
 * The swipe deck: the newcomer's card on top of the anchor's. Drag right/left
 * to call the winner — the same vocabulary as the web deck; vertical drags
 * never vote (they are scrolls on web, springs-back here). The name buttons
 * below always stay as the non-gesture path.
 */
@Composable
fun KnowPlayerDeck(next: KnowPlayerNext, busy: Boolean, onAnswer: (String) -> Unit) {
    val candidate = next.candidateName ?: return
    val anchor = next.anchorName ?: return
    val scope = rememberCoroutineScope()
    val x = remember(candidate, anchor) { Animatable(0f) }
    val y = remember(candidate, anchor) { Animatable(0f) }
    val thresholdPx = with(LocalDensity.current) { SwipeThreshold.toPx() }
    // One self-teaching nudge on first appear: the card wiggles sideways once.
    var hintDone by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (!hintDone) {
            hintDone = true
            x.animateTo(48f, tween(160))
            x.animateTo(-48f, tween(220))
            x.animateTo(0f, tween(160))
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(modifier = Modifier.fillMaxWidth().height(222.dp)) {
            Box(
                modifier = Modifier.fillMaxSize()
                    .offset(y = 20.dp)
                    .graphicsLayer { scaleX = 0.94f; scaleY = 0.94f }
                    .alpha(0.8f),
            ) {
                PlayerCardFace(name = anchor, imageUrl = next.anchorImageUrl, modifier = Modifier.fillMaxSize())
                Text(
                    anchor,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp),
                )
            }
            Box(
                modifier = Modifier.fillMaxSize()
                    .testTag("know_player_swipe_card")
                    .graphicsLayer {
                        translationX = x.value
                        translationY = y.value
                        rotationZ = x.value / 14f
                    }
                    .pointerInput(candidate, anchor, busy) {
                        detectDragGestures(
                            onDrag = { change, delta ->
                                change.consume()
                                if (!busy) {
                                    scope.launch {
                                        x.snapTo(x.value + delta.x)
                                        y.snapTo(y.value + delta.y)
                                    }
                                }
                            },
                            onDragEnd = {
                                val dx = x.value
                                // Horizontal only, like web: a vertical release springs back.
                                val choice = when {
                                    dx > thresholdPx -> "candidate"
                                    dx < -thresholdPx -> "anchor"
                                    else -> null
                                }
                                if (choice != null && !busy) onAnswer(choice)
                                scope.launch {
                                    x.animateTo(0f, tween(180))
                                    y.animateTo(0f, tween(180))
                                }
                            },
                            onDragCancel = {
                                scope.launch {
                                    x.animateTo(0f, tween(180))
                                    y.animateTo(0f, tween(180))
                                }
                            },
                        )
                    },
            ) {
                PlayerCardFace(name = candidate, imageUrl = next.candidateImageUrl, modifier = Modifier.fillMaxSize())
                SwipeBadge(
                    candidate, x.value / thresholdPx,
                    Modifier.align(Alignment.TopStart).padding(12.dp),
                )
                SwipeBadge(
                    anchor, -x.value / thresholdPx,
                    Modifier.align(Alignment.TopEnd).padding(12.dp),
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = { onAnswer("candidate") },
                enabled = !busy,
                modifier = Modifier.weight(1f),
            ) { Text(candidate, fontWeight = FontWeight.Bold) }
            OutlinedButton(
                onClick = { onAnswer("anchor") },
                enabled = !busy,
                modifier = Modifier.weight(1f),
            ) { Text(anchor, fontWeight = FontWeight.Bold) }
        }
        Row(horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
            TextButton(onClick = { onAnswer("tie") }, enabled = !busy) {
                Text(stringResource(R.string.know_player_about_same))
            }
            TextButton(onClick = { onAnswer("skip") }, enabled = !busy) {
                Text(stringResource(R.string.know_player_dont_know))
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            repeat(next.votesNeeded) { i ->
                Box(
                    Modifier.weight(1f).height(6.dp).clip(RoundedCornerShape(3.dp))
                        .background(
                            if (i < next.informativeVotes) MaterialTheme.colorScheme.primary
                            else MaterialTheme.colorScheme.surfaceVariant,
                        ),
                )
            }
        }
        Text(
            stringResource(R.string.know_player_progress, candidate, next.informativeVotes, next.votesNeeded),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
