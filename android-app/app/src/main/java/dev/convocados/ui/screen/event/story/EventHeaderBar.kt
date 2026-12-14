package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.BookmarkBorder
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.NorthEast
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.style

/** What the header needs to know: it never gets the date, the length or the price (the Next game block owns those). */
data class EventHeaderUi(
    val title: String,
    val location: String,
    /** Owner or event admin: the pencil, and "Add a place" when there is none. */
    val canEdit: Boolean,
    /** A cancelled game cannot be shared or followed. */
    val showShare: Boolean,
    val showFollow: Boolean,
    val following: Boolean,
)

/**
 * The top of the event page, flat on the page background: the title (whole, it wraps) with its actions (Edit for an
 * admin, Share, Follow, More), and where it is (one place link). Nothing else: it never says WHEN, how long, how
 * often or how much, the Next game block does. Everything else lives in the ⋮ sheet, which repeats Follow and Edit.
 */
@Composable
fun EventHeaderBar(
    ui: EventHeaderUi,
    onBack: () -> Unit,
    onEdit: () -> Unit,
    onShare: () -> Unit,
    onFollow: () -> Unit,
    onMore: () -> Unit,
    onOpenPlace: () -> Unit,
    onAddPlace: () -> Unit,
    modifier: Modifier = Modifier,
    showEditShortcut: Boolean = true,
) {
    Column(modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back)) }
            Spacer(Modifier.weight(1f))
            if (ui.canEdit && showEditShortcut) {
                IconButton(onClick = onEdit, modifier = Modifier.testTag("header-edit")) {
                    Icon(Icons.Default.Edit, stringResource(R.string.story_edit_date_time))
                }
            }
            if (ui.showShare) {
                IconButton(onClick = onShare, modifier = Modifier.testTag("header-share")) {
                    Icon(Icons.Default.Share, stringResource(R.string.share))
                }
            }
            if (ui.showFollow) {
                IconButton(onClick = onFollow, modifier = Modifier.testTag("header-follow")) {
                    Icon(
                        if (ui.following) Icons.Default.Bookmark else Icons.Default.BookmarkBorder,
                        stringResource(if (ui.following) R.string.story_following_game else R.string.story_follow_game),
                        tint = if (ui.following) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            IconButton(onClick = onMore, modifier = Modifier.testTag("header-more")) {
                Icon(Icons.Default.MoreVert, stringResource(R.string.story_more_actions))
            }
        }
        // The whole title, wrapped: a long name is never cut off.
        Text(
            ui.title,
            style = StoryTextRole.Title.style(),
            color = MaterialTheme.colorScheme.onBackground,
            modifier = Modifier.padding(horizontal = 12.dp).semantics { heading() }.testTag("header-title"),
        )
        PlaceRow(ui.location, ui.canEdit, onOpenPlace, onAddPlace)
    }
}

/** Where the game is: ONE link row (a tonal pin, the venue's name, the rest of the address under it). */
@Composable
private fun PlaceRow(location: String, canEdit: Boolean, onOpenPlace: () -> Unit, onAddPlace: () -> Unit) {
    val place = location.takeIf { it.isNotBlank() }?.let(::venueParts)
    if (place == null && !canEdit) return
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = 4.dp)
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = if (place != null) onOpenPlace else onAddPlace)
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .testTag("header-place"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(40.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Default.Place, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(24.dp))
        }
        if (place != null) {
            Column(Modifier.weight(1f)) {
                Text(place.venue, style = StoryTextRole.Section.style(), color = MaterialTheme.colorScheme.onBackground)
                place.address?.let {
                    Text(it, style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Icon(Icons.Default.NorthEast, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
        } else {
            Text(
                stringResource(R.string.story_location_optional),
                style = StoryTextRole.Label.style(),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
            )
        }
    }
}
