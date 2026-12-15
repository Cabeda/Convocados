package dev.convocados.wear.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text
import dev.convocados.wear.BuildConfig

/**
 * The build line shown at the foot of the auth and games lists (#2271):
 * `v<versionName> (<versionCode>)`. Both halves are needed — `versionName`
 * is `1.0.2` on every debug build, so only the timestamp-derived
 * `versionCode` tells one build from another.
 */
internal fun formatAppVersion(versionName: String, versionCode: Int): String =
    "v$versionName ($versionCode)"

/**
 * One muted footer line, shared by every screen that shows it so the format
 * and the round-bezel inset are answered once. It scrolls with its list as
 * the last item and wraps inside [roundListInset] at large font scales —
 * no `maxLines`/ellipsis, per the Wear round/square rule.
 *
 * [versionName]/[versionCode] default to this build's [BuildConfig] values.
 * Screenshot fixtures pass fixed values instead: a live `versionCode`
 * changes on every build, so a golden containing it would churn each minute.
 */
@Composable
internal fun AppVersionLabel(
    modifier: Modifier = Modifier,
    versionName: String = BuildConfig.VERSION_NAME,
    versionCode: Int = BuildConfig.VERSION_CODE,
) {
    Text(
        text = formatAppVersion(versionName, versionCode),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        modifier = modifier
            .fillMaxWidth()
            .roundListInset()
            .padding(top = 6.dp),
    )
}
