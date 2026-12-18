package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies the add-player confirmation i18n keys exist in all 6 supported
 * locales. Mirrors the web `src/test/i18n.test.ts` parity check.
 */
class StringsParityTest {
    private val newKeys = listOf(
        "add_player_confirm_title",
        "add_player_confirm_desc",
        "add_player_confirm_desc_email",
        "add_player_confirm_desc_bench",
        "add_player_confirm_desc_both",
        "add_player_in_flight",
        "anonymous_player",
        "view_releases",
        "randomize_title",
        "error_page_title",
        "error_offline_message",
        "retry",
        "back_to_games",
        "offline_showing",
        "event_push_row",
        "event_push_blocked",
        "match_events_title",
        "match_events_add_goal",
        "match_events_no_events",
        "match_events_goal_by",
        "match_events_assist_by",
        "match_events_own_goal",
        "match_events_penalty",
        "match_events_minute",
        "match_events_minute_label",
        "match_events_add_details",
        "match_events_select_scorer",
        "match_events_select_team",
        "match_events_team_one",
        "match_events_team_two",
        "match_events_top_scorers",
        "competition_settings",
        "competitive_rankings",
        "competitive_rankings_desc",
        "competitive_settings_locked",
        "advanced_settings",
        "this_device_title",
        "device_push_on",
        "device_push_off",
        "device_push_blocked",
        "open_notification_settings",
        "invite_opt_out_label",
        "invite_opt_out_desc",
        "linked_signins",
        "linked_signins_desc",
        "credential_password",
        "credential_google",
        "link_google_btn",
        "unlink_credential_btn",
        "credential_unlinked",
        "credential_unlink_error",
        "credential_load_error",
        "link_google_success",
        "link_google_error",
        "only_credential_hint",
        "merge_confirm_title",
        "merge_confirm_desc",
        "merge_confirm_btn",
        "merge_cancel_btn",
        "merge_success",
        "merge_error",
        "sign_in_with_passkey",
        "sign_in_with_passkey_unavailable",
        "no_passkey_on_device",
        "passkey_signin_failed",
        // ADR 0018 organizer automation (:app auto-confirm + digest).
        "auto_confirm_enabled",
        "auto_confirm_tooltip",
        "auto_confirm_threshold",
        "digest_mode",
        "digest_mode_hint",
        "digest_time",
    )

    @Test
    fun `default locale has all new keys`() {
        val parsed = parseResources(readStringsFile(""))
        for (key in newKeys) {
            assertTrue("Missing key in values/strings.xml: $key", parsed.containsKey(key))
        }
    }

    @Test
    fun `pt locale has all new keys`() {
        val parsed = parseResources(readStringsFile("-pt"))
        for (key in newKeys) {
            assertTrue("Missing key in values-pt/strings.xml: $key", parsed.containsKey(key))
        }
    }

    @Test
    fun `es locale has all new keys`() {
        val parsed = parseResources(readStringsFile("-es"))
        for (key in newKeys) {
            assertTrue("Missing key in values-es/strings.xml: $key", parsed.containsKey(key))
        }
    }

    @Test
    fun `fr locale has all new keys`() {
        val parsed = parseResources(readStringsFile("-fr"))
        for (key in newKeys) {
            assertTrue("Missing key in values-fr/strings.xml: $key", parsed.containsKey(key))
        }
    }

    @Test
    fun `de locale has all new keys`() {
        val parsed = parseResources(readStringsFile("-de"))
        for (key in newKeys) {
            assertTrue("Missing key in values-de/strings.xml: $key", parsed.containsKey(key))
        }
    }

    @Test
    fun `it locale has all new keys`() {
        val parsed = parseResources(readStringsFile("-it"))
        for (key in newKeys) {
            assertTrue("Missing key in values-it/strings.xml: $key", parsed.containsKey(key))
        }
    }

    @Test
    fun `elo_explainer describes OpenSkill in every locale`() {
        for (suffix in listOf("", "-pt", "-es", "-fr", "-de", "-it")) {
            val parsed = parseResources(readStringsFile(suffix))
            val explainer = parsed["elo_explainer"]
            assertNotNull("Missing elo_explainer in values$suffix/strings.xml", explainer)
            assertTrue(
                "values$suffix/elo_explainer must name the OpenSkill engine",
                explainer!!.contains("OpenSkill"),
            )
            assertFalse(
                "values$suffix/elo_explainer must not teach a K= constant",
                Regex("K\\s*=").containsMatchIn(explainer),
            )
        }
    }

    /**
     * Loads the raw production strings.xml for the given locale suffix from the
     * module's source tree. Unit tests run with the module directory as their
     * working directory, and AGP merges resources into values.xml at build time,
     * so the raw files can only be read reliably from src/main/res on disk.
     */
    private fun readStringsFile(localeSuffix: String): String {
        val file = File("src/main/res/values$localeSuffix/strings.xml")
        check(file.isFile) { "strings.xml not found at ${file.absolutePath}" }
        return file.readText()
    }

    /**
     * Minimal strings.xml parser: extracts <string name="key">value</string>
     * entries. Sufficient for parity checks; doesn't try to handle escapes
     * beyond the common ones.
     */
    private fun parseResources(xml: String): Map<String, String> {
        val result = mutableMapOf<String, String>()
        val regex = Regex("""<string\s+name="([^"]+)"\s*>([^<]*)</string>""")
        for (match in regex.findAll(xml)) {
            result[match.groupValues[1]] = match.groupValues[2]
        }
        return result
    }
}
