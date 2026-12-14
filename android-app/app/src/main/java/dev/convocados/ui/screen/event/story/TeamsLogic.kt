package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.Player
import dev.convocados.data.api.TeamResult
import dev.convocados.data.api.UserProfile
import dev.convocados.util.findSelfRosterRow

/**
 * Pure view rules for the Teams block of the event page. A 1:1 port of the teams half of `src/lib/teamsView.ts`.
 * No Compose, no I/O: tested in `TeamsLogicTest`, and the composables only render what these say.
 */

/** The names every new event starts with: a group that never renamed its teams sees "Team 1" and "Team 2". */
private val STOCK_NAMES = listOf("Ninjas", "Gunas")

/** What a team column is called: its own name when the group chose one, else a plain "Team 1" / "Team 2". */
sealed interface TeamTitle {
    /** The group never chose a name: the screen says "Team 1" / "Team 2" in the viewer's language. */
    data object Stock : TeamTitle

    data class Custom(val name: String) : TeamTitle
}

fun teamTitle(name: String, index: Int): TeamTitle =
    if (name == STOCK_NAMES.getOrNull(index)) TeamTitle.Stock else TeamTitle.Custom(name)

/** The stored name a team has when the group never chose one. */
fun defaultTeamName(index: Int): String = STOCK_NAMES.getOrElse(index) { "" }

/** The longest team name the server keeps (`team-names.ts` cuts at 50). */
const val TEAM_NAME_MAX = 50

/**
 * What a rename sends, or null when there is nothing to send. A port of `save` in the web's `TeamColumns`: the field
 * starts from the name the column shows ([label]), so what is typed is what the group will see; the same name changes
 * nothing, and an empty one puts the team back to its stock name.
 */
fun renamedTo(index: Int, team: String, label: String, typed: String): String? {
    val clean = typed.trim().take(TEAM_NAME_MAX)
    val value = clean.ifEmpty { defaultTeamName(index) }
    return if (clean == label || value == team) null else value
}

/** The pair `PUT /team-names` takes: both names, the side that was not renamed as it is. */
fun namesAfterRename(index: Int, name: String, one: String, two: String): Pair<String, String> =
    if (index == 0) name to two else one to name

/** Which team (0 or 1) the viewer plays in, matched through their account first and by name only as a fallback. */
fun viewerTeamIndex(teams: List<TeamResult>, players: List<Player>, viewer: UserProfile?): Int? {
    val row = findSelfRosterRow(players, viewer) ?: return null
    val index = teams.indexOfFirst { team -> team.members.any { it.name == row.name } }
    return if (index == -1) null else index
}

/** Drawing needs at least two names; below that the control says so instead of disappearing. */
fun drawGateOpen(count: Int): Boolean = count >= 2

/** What a tap on "Draw" does. */
enum class DrawStep { Redraw, Early, Now }

/**
 * Ask before replacing teams that exist, ask before drawing from a list that is not full yet, and draw at once
 * otherwise.
 */
fun drawStep(hasTeams: Boolean, count: Int, max: Int): DrawStep = when {
    hasTeams -> DrawStep.Redraw
    count < max -> DrawStep.Early
    else -> DrawStep.Now
}

/**
 * The rating next to a name shows for a balanced game whose organizer has not hidden it — and always to
 * the owner/admin while Elo is on, so the organizer can see the numbers behind a draw that looks uneven.
 * (The ratings endpoint itself already refuses everyone else.)
 */
fun showRatings(balanced: Boolean, hideEloInTeams: Boolean, eloEnabled: Boolean = false, isManager: Boolean = false): Boolean =
    (balanced && !hideEloInTeams) || (isManager && eloEnabled)

/**
 * The teams block exists only while the game is open or being played. Between a weekly game's end and its reset the
 * teams are still the finished game's, and the block is not drawn.
 */
fun teamsBlockVisible(phase: NextGamePhase): Boolean = phase == NextGamePhase.Open || phase == NextGamePhase.Live

/**
 * The people who are playing but sit in no team (they joined after the draw): listed on their own, not lost.
 * [normalize] is the repo's name match, so "João" and "joao" are the same person.
 */
fun undrawnPlayers(active: List<Player>, teams: List<TeamResult>, normalize: (String) -> String): List<Player> {
    if (teams.isEmpty()) return emptyList()
    val inTeams = teams.flatMap { t -> t.members.map { normalize(it.name) } }.toSet()
    return active.filter { normalize(it.name) !in inTeams }
}

/** Whoever the drawn teams already name is playing wherever the roster says they are: they are not "on the bench". */
fun benchWithoutDrawn(bench: List<Player>, teams: List<TeamResult>, normalize: (String) -> String): List<Player> {
    if (teams.isEmpty()) return bench
    val inTeams = teams.flatMap { t -> t.members.map { normalize(it.name) } }.toSet()
    return bench.filter { normalize(it.name) !in inTeams }
}

/** "Ana M." for each name: whole words only. Names that would collide stay in full. A port of `shortNames`. */
fun shortNames(names: List<String>): List<String> {
    val short = names.map { full ->
        val words = full.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.size < 2) full.trim() else "${words.first()} ${words.last().codePointAt(0).let { String(Character.toChars(it)) }.uppercase()}."
    }
    val seen = short.groupingBy { it.lowercase() }.eachCount()
    return short.mapIndexed { i, s -> if ((seen[s.lowercase()] ?: 0) > 1) names[i].trim() else s }
}

/**
 * Whether a name's layout cut a word in two: [lineEnds] are the offsets where each line of [text] stops. A break after a
 * space, a hyphen or a newline is clean; a break between two letters is not. (A single token wider than the whole
 * column cannot help it.) The teams column uses this to give a long name the full width instead of squeezing it
 * beside the move arrow.
 */
fun breaksMidWord(text: String, lineEnds: List<Int>): Boolean =
    lineEnds.dropLast(1).any { end ->
        end in 1 until text.length && !text[end - 1].isWhitespace() && text[end - 1] != '-' && !text[end].isWhitespace()
    }
