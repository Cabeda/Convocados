package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies the Season Rank reveal / explainer i18n keys exist in all 6
 * supported locales, mirroring the web `src/test/i18n.test.ts` parity check.
 */
class SeasonRankStringsParityTest {
    private val rankKeys = listOf(
        "post_game_rank_standing_title",
        "post_game_rank_updated_title",
        "post_game_rank_delta",
        "post_game_rank_place",
        "post_game_rank_place_move",
        "post_game_rank_tier_up",
        "post_game_rank_to_next",
        "post_game_rank_why",
        "post_game_rank_why_aria",
        "post_game_rank_dismiss",
        "post_game_rank_cue",
        "post_game_rank_view_season",
        "post_game_rank_view_season_aria",
        "post_game_rank_crew_label",
        "post_game_rank_crew_place",
        "post_game_rank_crew_points",
        "post_game_rank_crew_points_delta",
        "post_game_result_eyebrow",
        "post_game_show_tasks",
        "post_game_no_score_yet",
        "season_rank_top_tier",
        "season_rank_how_it_works",
        "rank_explainer_link_desc",
        // ADR 0058: the Season player table, its columns, the "decided by" lines and the rules block.
        "season_table_caption_ranked",
        "season_table_caption_sorted",
        "season_table_reset",
        "season_col_name",
        "season_col_rp",
        "season_col_played",
        "season_col_wins",
        "season_col_draws",
        "season_col_losses",
        "season_col_team_goals_for",
        "season_col_team_goals_against",
        "season_col_team_goal_difference",
        "season_col_goals",
        "season_col_assists",
        "season_col_mvp",
        "season_table_record",
        "season_table_team_gd",
        "season_table_team_goals_note",
        "season_table_games_title",
        "season_table_no_games",
        "season_table_expand",
        "season_table_collapse",
        "season_game_side_one",
        "season_game_side_two",
        "season_result_win",
        "season_result_draw",
        "season_result_loss",
        "season_decided_rp",
        "season_decided_games",
        "season_decided_goal_difference",
        "season_decided_goals_for",
        "season_decided_wins",
        "season_decided_level",
        "season_rules_toggle",
        "season_rules_points",
        "season_rules_tiers",
        "season_rules_shared_place",
        "season_standings",
        "story_stakes_you_rp",
    )

    /** ADR 0058 removed the provisional state: its copy must be gone from every locale, not left to rot. */
    private val removedKeys = listOf(
        "season_rank_provisional",
        "post_game_rank_unlock",
        "story_stakes_provisional",
        "story_stakes_rank_delta",
    )

    @Test
    fun `all locales have the Season Rank keys`() {
        for (suffix in listOf("", "-pt", "-es", "-fr", "-de", "-it")) {
            val parsed = parseResources(readStringsFile(suffix))
            for (key in rankKeys) {
                assertTrue("Missing key in values$suffix/strings.xml: $key", parsed.containsKey(key))
            }
        }
    }

    @Test
    fun `the provisional copy is gone from all locales`() {
        for (suffix in listOf("", "-pt", "-es", "-fr", "-de", "-it")) {
            val parsed = parseResources(readStringsFile(suffix))
            for (key in removedKeys) {
                assertTrue("Removed key still in values$suffix/strings.xml: $key", !parsed.containsKey(key))
            }
        }
    }

    private fun readStringsFile(localeSuffix: String): String {
        val file = File("src/main/res/values$localeSuffix/strings.xml")
        check(file.isFile) { "strings.xml not found at ${file.absolutePath}" }
        return file.readText()
    }

    private fun parseResources(xml: String): Map<String, String> {
        val result = mutableMapOf<String, String>()
        val regex = Regex("""<string\s+name="([^"]+)"\s*>([^<]*)</string>""")
        for (match in regex.findAll(xml)) {
            result[match.groupValues[1]] = match.groupValues[2]
        }
        return result
    }
}
