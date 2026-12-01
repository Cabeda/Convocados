package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Assignment
import androidx.compose.material.icons.filled.FormatListNumbered
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.BookmarkBorder
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.EmojiPeople
import androidx.compose.material.icons.filled.EventBusy
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Leaderboard
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.PersonOutline
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SportsSoccer
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.style

/** The owner line at the top of the sheet: "Managed by Ana", a link to their profile. */
data class MenuOwner(val id: String, val name: String)

private fun MenuGroupId.label(): Int = when (this) {
    MenuGroupId.Game -> R.string.story_menu_group_game
    MenuGroupId.Back -> R.string.story_menu_group_back
    MenuGroupId.You -> R.string.story_menu_group_you
    MenuGroupId.Manage -> R.string.story_menu_group_manage
}

private fun MenuItemId.label(following: Boolean): Int = when (this) {
    MenuItemId.Ics, MenuItemId.Gcal -> R.string.story_menu_calendar
    MenuItemId.Cancel -> R.string.story_cancel_game
    MenuItemId.History -> R.string.story_menu_history
    MenuItemId.Seasons -> R.string.story_menu_seasons
    MenuItemId.Attendance -> R.string.story_attendance
    MenuItemId.Log -> R.string.story_activity_log
    MenuItemId.Ratings -> R.string.story_menu_ratings
    MenuItemId.Payments -> R.string.story_payments_page_title
    MenuItemId.Watch -> R.string.story_watch_score
    MenuItemId.Notifications -> R.string.story_my_notifications_menu
    MenuItemId.Lineup -> R.string.story_menu_manage_lineup
    MenuItemId.Settings -> R.string.story_menu_event_settings
    MenuItemId.Transfer -> R.string.transfer_ownership
    MenuItemId.Follow -> if (following) R.string.story_following_game else R.string.story_follow_game
    MenuItemId.Edit -> R.string.story_edit_date_time
}

private fun MenuItemId.icon(following: Boolean): ImageVector = when (this) {
    MenuItemId.Ics, MenuItemId.Gcal -> Icons.Default.CalendarMonth
    MenuItemId.Cancel -> Icons.Default.EventBusy
    MenuItemId.History -> Icons.Default.History
    MenuItemId.Seasons -> Icons.Default.Leaderboard
    MenuItemId.Attendance -> Icons.Default.EmojiPeople
    MenuItemId.Log -> Icons.AutoMirrored.Filled.Assignment
    MenuItemId.Ratings -> Icons.Default.EmojiEvents
    MenuItemId.Payments -> Icons.Default.Payments
    MenuItemId.Watch -> Icons.Default.SportsSoccer
    MenuItemId.Notifications -> Icons.Default.Notifications
    MenuItemId.Lineup -> Icons.Default.FormatListNumbered
    MenuItemId.Settings -> Icons.Default.Settings
    MenuItemId.Transfer -> Icons.Default.SwapHoriz
    MenuItemId.Follow -> if (following) Icons.Default.Bookmark else Icons.Default.BookmarkBorder
    MenuItemId.Edit -> Icons.Default.Edit
}

/**
 * The ⋮ menu: a Material 3 bottom sheet of groups of 48dp rows (This game / Look back / You / Manage) under a
 * visible Close. Which rows are there is decided by `menuGroups` (pure, unit-tested); this only draws them.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EventMenuSheet(
    groups: List<MenuGroup>,
    owner: MenuOwner?,
    following: Boolean,
    onSelect: (MenuItemId) -> Unit,
    onOpenOwner: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false)) {
        Column(Modifier.navigationBarsPadding().testTag("event-menu")) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.story_more_actions),
                    style = StoryTextRole.Section.style(),
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                IconButton(onClick = onDismiss) { Icon(Icons.Default.Close, stringResource(R.string.story_close_menu)) }
            }
            Column(Modifier.verticalScroll(rememberScrollState())) {
                owner?.let {
                    MenuRow(
                        icon = Icons.Default.PersonOutline,
                        label = stringResource(R.string.story_managed_by, it.name),
                        onClick = { onOpenOwner(it.id) },
                        muted = true,
                    )
                }
                groups.forEach { group ->
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Text(
                        stringResource(group.id.label()),
                        style = StoryTextRole.Section.style(),
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp).semantics { heading() },
                    )
                    group.items.forEach { item ->
                        MenuRow(
                            icon = item.icon(following),
                            label = stringResource(item.label(following)),
                            onClick = { onSelect(item) },
                            destructive = item == MenuItemId.Cancel,
                            tag = "menu-${item.name.lowercase()}",
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MenuRow(icon: ImageVector, label: String, onClick: () -> Unit, destructive: Boolean = false, muted: Boolean = false, tag: String = "") {
    val color = when {
        destructive -> MaterialTheme.colorScheme.error
        muted -> MaterialTheme.colorScheme.onSurfaceVariant
        else -> MaterialTheme.colorScheme.onSurface
    }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(icon, null, tint = color, modifier = Modifier.size(24.dp))
        Text(label, style = StoryTextRole.Caption.style(), color = color)
    }
}
