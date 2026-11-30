package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Repeat
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.style

/**
 * What a one-off game offers once it has ended, instead of a next game: "Play again?". The people who run it choose
 * (make it weekly, or plan another); everyone else is told who to ask. Flat on the page, no card.
 */
@Composable
fun PlayAgain(
    view: PlayAgainView,
    busy: Boolean,
    error: String?,
    onMakeWeekly: () -> Unit,
    onPlanAnother: () -> Unit,
    onDismissError: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxWidth().testTag("play-again")) {
        Text(
            stringResource(R.string.story_pa_title),
            style = StoryTextRole.Section.style(),
            modifier = Modifier.heightIn(min = 44.dp).semantics { heading() }.testTag("play-again-heading"),
        )
        when (view) {
            PlayAgainView.Manage -> {
                Text(
                    stringResource(R.string.story_pa_manage),
                    style = StoryTextRole.Caption.style(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (error != null) {
                    Row(
                        Modifier.fillMaxWidth().padding(top = 12.dp).semantics { liveRegion = LiveRegionMode.Assertive }.testTag("play-again-error"),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(error, style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.error, modifier = Modifier.weight(1f))
                        IconButton(onClick = onDismissError, modifier = Modifier.testTag("play-again-error-dismiss")) {
                            Icon(Icons.Default.Close, stringResource(R.string.dismiss), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = onMakeWeekly,
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp).heightIn(min = 56.dp).testTag("play-again-weekly"),
                    ) {
                        Icon(Icons.Default.Repeat, null, Modifier.padding(end = 8.dp))
                        Text(stringResource(R.string.recurrence_make_weekly), style = StoryTextRole.Section.style(), textAlign = TextAlign.Center)
                    }
                    OutlinedButton(
                        onClick = onPlanAnother,
                        modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp).heightIn(min = 48.dp).testTag("play-again-plan"),
                    ) {
                        Text(stringResource(R.string.story_pa_plan_another), style = StoryTextRole.Label.style(), textAlign = TextAlign.Center)
                    }
                }
            }
            is PlayAgainView.Ask -> Text(
                if (view.owner != null) stringResource(R.string.story_pa_ask, view.owner) else stringResource(R.string.story_pa_ask_nobody),
                style = StoryTextRole.Caption.style(),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("play-again-ask"),
            )
        }
    }
}
