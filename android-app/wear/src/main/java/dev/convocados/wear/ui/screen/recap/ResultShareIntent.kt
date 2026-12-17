package dev.convocados.wear.ui.screen.recap

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent

/**
 * Hands the recap text to the watch's own system share chooser — the standalone
 * watch has no phone share sheet to drive, and a Data-Layer relay would fail on
 * an LTE watch with no phone nearby.
 *
 * Returns true only when a target was actually found: an `ActivityNotFoundException`
 * means nothing was sent, so the caller neither counts the share nor claims it.
 */
internal object ResultShareIntent {
    fun share(context: Context, text: String, chooserTitle: String): Boolean {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, text.lineSequence().first())
            putExtra(Intent.EXTRA_TEXT, text)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            context.startActivity(Intent.createChooser(send, chooserTitle))
            true
        } catch (e: ActivityNotFoundException) {
            false
        }
    }
}
