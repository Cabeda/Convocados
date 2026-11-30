package dev.convocados.ui.screen.event.story

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** "27 Nov": the quiet date in the recap's caption, in the game's own time zone and the viewer's language. */
fun recapDateLabel(iso: String, timezone: String, locale: Locale): String = runCatching {
    val zone = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneId.systemDefault())
    DateTimeFormatter.ofPattern("d MMM", locale).withZone(zone).format(Instant.parse(iso))
}.getOrDefault(iso)
