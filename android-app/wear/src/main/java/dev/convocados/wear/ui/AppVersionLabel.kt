package dev.convocados.wear.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text
import dev.convocados.wear.BuildConfig
import dev.convocados.wear.ui.theme.TextMuted

/**
 * The one line that names the running build, shared by the signed-out and
 * games screens. Plain function so the format can be pinned without Compose.
 *
 * Both values are shown: `versionCode` is timestamp-derived and is the only
 * value that distinguishes builds, while `versionName` is hardcoded to "1.0.2"
 * on every debug build and would otherwise read as "latest" everywhere.
 */
fun appVersionText(versionName: String, versionCode: Int): String =
    "v$versionName ($versionCode)"

/**
 * A muted `labelSmall` row, inset for the round bezel, used as the last item of
 * the auth and games lists so it scrolls with the content and is not clipped.
 */
@Composable
fun AppVersionLabel(modifier: Modifier = Modifier) {
    Text(
        text = appVersionText(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
        style = MaterialTheme.typography.labelSmall,
        color = TextMuted,
        textAlign = TextAlign.Center,
        modifier = modifier.fillMaxWidth().roundListInset(),
    )
}
