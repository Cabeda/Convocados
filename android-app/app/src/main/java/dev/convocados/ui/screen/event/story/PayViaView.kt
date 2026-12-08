package dev.convocados.ui.screen.event.story

import android.content.ClipData
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.PaymentMethod
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.style
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
private fun methodLabel(method: PaymentMethod): String = stringResource(
    when (method.type) {
        "phone" -> R.string.story_pay_method_phone
        "mbway" -> R.string.story_pay_method_mbway
        "revolut_tag" -> R.string.story_pay_method_revolut_tag
        "revolut_link" -> R.string.story_pay_method_revolut_link
        "iban" -> R.string.story_pay_method_iban
        "cash" -> R.string.story_pay_method_cash
        else -> R.string.story_pay_method_other
    },
)

/** What the pay row says about HOW to pay the collector: their methods, or plainly that they have not said. */
@Composable
fun PayHowBlock(how: PayHow, payerName: String, onOpenPayments: () -> Unit, modifier: Modifier = Modifier) {
    when (how) {
        is PayHow.Methods -> PayVia(how.items, modifier)
        PayHow.NoDetails -> Text(
            stringResource(R.string.story_collect_no_details, payerName),
            style = StoryTextRole.Fine.style(),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = modifier.padding(vertical = 4.dp).testTag("pay-no-details"),
        )
        PayHow.OpenPayments -> TextButton(onClick = onOpenPayments, modifier = modifier.heightIn(min = 44.dp).testTag("pay-how-to")) {
            Text(stringResource(R.string.story_how_to_pay), style = StoryTextRole.Label.style())
        }
    }
}

/** Open Revolut with the amount filled in, call, or copy an MB Way number or IBAN. Cash and free text are read, not tapped. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PayVia(items: List<PayViaItem>, modifier: Modifier = Modifier) {
    if (items.isEmpty()) return
    val uri = LocalUriHandler.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(copied) { if (copied != null) { delay(2500); copied = null } }
    val copiedText = stringResource(R.string.story_pay_via_copied)
    Column(modifier.testTag("pay-via")) {
        // Always there, so a screen reader hears "Copied" when it arrives.
        androidx.compose.foundation.layout.Box(Modifier.semantics { liveRegion = LiveRegionMode.Polite; contentDescription = if (copied != null) copiedText else "" })
        items.forEachIndexed { index, item ->
            val key = "${item.method.type}-$index"
            val method = methodLabel(item.method)
            FlowRow(Modifier, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.Center) {
                when (item) {
                    is PayViaItem.OpenRevolut -> PayLink(stringResource(R.string.story_pay_via_open, method) + item.note, key) { runCatching { uri.openUri(item.href) } }
                    is PayViaItem.Call -> PayLink(stringResource(R.string.story_pay_via_call, item.shown) + item.note, key) { runCatching { uri.openUri(item.href) } }
                    is PayViaItem.CopyValue -> {
                        Text(
                            "$method ${item.shown}${item.note}",
                            style = StoryTextRole.Caption.style(),
                            modifier = Modifier.heightIn(min = 44.dp).padding(vertical = 10.dp),
                        )
                        val copyAria = stringResource(R.string.story_pay_via_copy_aria, method, item.shown)
                        TextButton(
                            onClick = {
                                scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(method, item.method.value))) }
                                copied = key
                            },
                            modifier = Modifier.heightIn(min = 44.dp).semantics { contentDescription = copyAria }.testTag("pay-copy-$key"),
                        ) {
                            Text(
                                stringResource(if (copied == key) R.string.story_pay_via_copied else R.string.story_pay_via_copy),
                                style = StoryTextRole.Label.style(),
                            )
                        }
                    }
                    is PayViaItem.Read -> Text(
                        "$method: ${item.shown}${item.note}",
                        style = StoryTextRole.Caption.style(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.heightIn(min = 44.dp).padding(vertical = 10.dp).testTag("pay-read-$key"),
                    )
                }
            }
        }
    }
}

@Composable
private fun PayLink(text: String, key: String, onClick: () -> Unit) {
    // No side padding: the link lines up with the method rows above and below it.
    TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 0.dp), modifier = Modifier.heightIn(min = 44.dp).testTag("pay-link-$key")) {
        Text(text, style = StoryTextRole.Label.style().copy(textDecoration = TextDecoration.Underline), color = MaterialTheme.colorScheme.primary)
    }
}
