package dev.convocados.ui.screen.event

import dev.convocados.ui.screen.event.story.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported from `src/test/eventStory.test.ts`: the same rules, the same cases. */
class EventStoryTest {
    private val hour = 3_600_000L
    private val now = 1_800_000_000_000L
    private val far = now + 72 * hour

    // ── recapPhase ────────────────────────────────────────────────────────────
    private fun phase(
        nextKickoffMs: Long? = far, hasLastGame: Boolean = true, weekly: Boolean = true, cancelled: Boolean = false,
        role: RecapRole = RecapRole.Played, taskCount: Int = 0, seen: Boolean = true, owesShare: Boolean = false, addScorePending: Boolean = false,
    ) = recapPhase(RecapPhaseInput(now, nextKickoffMs, hasLastGame, weekly, cancelled, role, taskCount, seen, owesShare, addScorePending))

    @Test fun `hidden without a last game or when it was cancelled`() {
        assertEquals(RecapPhase.Hidden, phase(hasLastGame = false))
        assertEquals(RecapPhase.Hidden, phase(cancelled = true, taskCount = 2, seen = false))
    }

    @Test fun `a player with tasks left sees the full card even when seen`() =
        assertEquals(RecapPhase.Full, phase(taskCount = 1, seen = true))

    @Test fun `a player with nothing left sees the full card once, then the strip`() {
        assertEquals(RecapPhase.Full, phase(seen = false))
        assertEquals(RecapPhase.Strip, phase(seen = true))
    }

    @Test fun `a signed-out viewer sees the full card once, then the strip`() {
        assertEquals(RecapPhase.Full, phase(role = RecapRole.SignedOut, seen = false))
        assertEquals(RecapPhase.Strip, phase(role = RecapRole.SignedOut, seen = true))
    }

    @Test fun `a benched or absent viewer never sees the banner, even with tasks`() {
        assertEquals(RecapPhase.Hidden, phase(role = RecapRole.Benched, seen = false))
        assertEquals(RecapPhase.Hidden, phase(role = RecapRole.Absent, seen = false))
        assertEquals(RecapPhase.Hidden, phase(role = RecapRole.Absent, taskCount = 1))
        assertEquals(RecapPhase.Hidden, phase(role = RecapRole.Absent, owesShare = true))
        assertEquals(RecapPhase.Hidden, phase(role = RecapRole.Absent, addScorePending = true, nextKickoffMs = now + 2 * hour))
    }

    @Test fun `a weekly event within 6h of the next kickoff hides the recap`() {
        assertEquals(RecapPhase.Hidden, phase(nextKickoffMs = now + RECAP_HIDE_BEFORE_KICKOFF_MS))
        assertEquals(RecapPhase.Hidden, phase(nextKickoffMs = now + 2 * hour, taskCount = 2, seen = false))
    }

    @Test fun `just outside the 6h window the strip stays`() =
        assertEquals(RecapPhase.Strip, phase(nextKickoffMs = now + RECAP_HIDE_BEFORE_KICKOFF_MS + 1))

    @Test fun `game day keeps a reminder while the score is missing, even after kickoff`() {
        assertEquals(RecapPhase.Reminder, phase(nextKickoffMs = now + 2 * hour, taskCount = 1, addScorePending = true))
        assertEquals(RecapPhase.Reminder, phase(nextKickoffMs = now - hour, addScorePending = true))
        assertEquals(RecapPhase.Reminder, phase(nextKickoffMs = now + 2 * hour, addScorePending = true, owesShare = true))
    }

    @Test fun `game day keeps a reminder for a viewer who still owes, nothing otherwise`() {
        assertEquals(RecapPhase.Reminder, phase(nextKickoffMs = now + hour, owesShare = true))
        assertEquals(RecapPhase.Hidden, phase(nextKickoffMs = now + hour, owesShare = false))
        assertEquals(RecapPhase.Hidden, phase(nextKickoffMs = now - hour))
    }

    @Test fun `a cancelled or missing last game hides everything, score pending or not`() {
        assertEquals(RecapPhase.Hidden, phase(nextKickoffMs = now + 2 * hour, addScorePending = true, cancelled = true))
        assertEquals(RecapPhase.Hidden, phase(nextKickoffMs = now + 2 * hour, addScorePending = true, hasLastGame = false))
    }

    @Test fun `a one-off never hides the recap`() {
        assertEquals(RecapPhase.Strip, phase(weekly = false, nextKickoffMs = now + hour))
        assertEquals(RecapPhase.Full, phase(weekly = false, nextKickoffMs = null, taskCount = 1))
    }

    @Test fun `a weekly event with an unknown next kickoff keeps the strip`() =
        assertEquals(RecapPhase.Strip, phase(nextKickoffMs = null))

    // ── recapTasks ────────────────────────────────────────────────────────────
    private fun row(name: String, status: String, amount: Double = 5.0, isPayer: Boolean = false) =
        RecapPayment("ep-$name", name, amount, status, isPayer)

    private val roll = listOf(row("Ana", "pending"), row("Rui", "paid"), row("Maria", "paid", 5.0, true))

    private fun tasks(
        role: RecapRole = RecapRole.Played, canManage: Boolean = false, hasLastGame: Boolean = true, latestHistoryId: String? = "h1",
        pendingGameId: String? = null, hasScore: Boolean = true, hasCost: Boolean = true, mvpEnabled: Boolean = true,
        myMvpComplete: Boolean = false, viewerName: String? = "Ana", viewerNames: List<String> = emptyList(),
        viewerPaymentSettled: Boolean = false, gameMode: String? = "tracked", payerName: String? = "Maria",
        payments: List<RecapPayment>? = roll, allPaid: Boolean = false, payerHasPaymentDetails: Boolean = false, setsScoring: Boolean = false,
    ) = recapTasks(RecapTasksInput(
        role, canManage, hasLastGame, latestHistoryId, pendingGameId, hasScore, hasCost, mvpEnabled, myMvpComplete, viewerName,
        viewerNames, viewerPaymentSettled, gameMode, payerName, payments, allPaid, payerHasPaymentDetails, setsScoring,
    ))

    private fun kinds(t: List<RecapTask>) = t.map { it::class.simpleName }

    @Test fun `a player who owes with the score in gets mvp then pay`() = assertEquals(listOf("Mvp", "Pay"), kinds(tasks()))

    @Test fun `the pay task carries the amount, the collector and whether there are details`() {
        assertEquals(RecapTask.Pay(true, 5.0, "Maria", "ep-Ana", false), tasks()[1])
        assertEquals(true, (tasks(payerHasPaymentDetails = true)[1] as RecapTask.Pay).hasPaymentDetails)
    }

    @Test fun `a missing score comes first and leaves no mvp`() = assertEquals(listOf("AddScore", "Pay"), kinds(tasks(hasScore = false)))

    @Test fun `add score is inline only when a game can take it`() {
        assertEquals(RecapTask.AddScore(true, true), tasks(hasScore = false)[0])
        assertEquals(RecapTask.AddScore(true, false), tasks(hasScore = false, latestHistoryId = null)[0])
        // An ended one-off has no history row yet, but its live game takes the score.
        assertEquals(RecapTask.AddScore(true, true), tasks(hasScore = false, latestHistoryId = null, pendingGameId = "g1")[0])
        assertTrue("mvp needs a real history row", "Mvp" !in kinds(tasks(latestHistoryId = null, pendingGameId = "g1")))
    }

    @Test fun `sets-scored sports go to History`() {
        assertEquals(RecapTask.AddScore(true, false), tasks(hasScore = false, setsScoring = true)[0])
        assertTrue(isSetsScoringSport("Padel"))
        assertTrue(!isSetsScoringSport("football"))
    }

    @Test fun `the add-score deep link goes where the score can be saved`() {
        assertEquals(AddScoreTarget.Inline, addScoreDeepLinkTarget(tasks(hasScore = false)))
        assertEquals(AddScoreTarget.History, addScoreDeepLinkTarget(tasks(hasScore = false, setsScoring = true)))
        assertEquals(AddScoreTarget.History, addScoreDeepLinkTarget(tasks(hasScore = false, latestHistoryId = null)))
        assertNull(addScoreDeepLinkTarget(tasks(hasScore = true)))
        assertNull(addScoreDeepLinkTarget(tasks(hasScore = false, role = RecapRole.Absent)))
        assertNull(addScoreDeepLinkTarget(emptyList()))
    }

    @Test fun `mvp drops when off, already voted or without a history row`() {
        assertEquals(listOf("Pay"), kinds(tasks(mvpEnabled = false)))
        assertEquals(listOf("Pay"), kinds(tasks(myMvpComplete = true)))
        assertEquals(listOf("Pay"), kinds(tasks(latestHistoryId = null)))
    }

    @Test fun `no pay task without a cost, once settled, once sent, untracked, or off the roll`() {
        assertEquals(listOf("Mvp"), kinds(tasks(hasCost = false, payments = null)))
        assertEquals(listOf("Mvp"), kinds(tasks(viewerPaymentSettled = true)))
        assertEquals(listOf("Mvp"), kinds(tasks(payments = listOf(row("Ana", "sent"), row("Maria", "paid", 5.0, true)))))
        assertEquals(listOf("Mvp"), kinds(tasks(gameMode = "untracked")))
        assertEquals(listOf("Mvp"), kinds(tasks(viewerName = "Zed")))
    }

    @Test fun `the viewer's row matches without case or edge spaces`() = assertEquals(listOf("Mvp", "Pay"), kinds(tasks(viewerName = "  ana ")))

    @Test fun `nobody collecting is information for a player and a task for an admin`() {
        assertEquals(RecapTask.NoPayer(false, 5.0, false), tasks(payerName = null)[1])
        assertEquals(RecapTask.NoPayer(true, 5.0, true), tasks(canManage = true, payerName = null)[1])
        assertEquals(1, pendingTaskCount(tasks(payerName = null)))
        assertEquals(2, pendingTaskCount(tasks(payerName = null, canManage = true)))
        assertEquals(0, pendingTaskCount(emptyList()))
    }

    @Test fun `the collector sees progress, and a nudge only when somebody says they paid`() {
        val progress = tasks(viewerName = "Maria", payerName = "Maria", myMvpComplete = true,
            payments = listOf(row("Ana", "pending"), row("Rui", "paid"), row("Maria", "paid", 5.0, true)))
        assertEquals(listOf<RecapTask>(RecapTask.Collect(false, 2, 3, 0)), progress)
        val nudge = tasks(viewerName = "Maria", payerName = "Maria", myMvpComplete = true,
            payments = listOf(row("Ana", "sent"), row("Rui", "paid"), row("Maria", "paid", 5.0, true)))
        assertEquals(RecapTask.Collect(true, 2, 3, 1), nudge.single())
    }

    @Test fun `an admin who is only watching is not told who collects`() =
        assertEquals(emptyList<RecapTask>(), tasks(role = RecapRole.Absent, canManage = true, viewerName = "Boss", myMvpComplete = true))

    @Test fun `a linked roster name stands in for a different account name`() {
        assertEquals("ep-Ana", (tasks(viewerName = "anab99", viewerNames = listOf("anab99", "Ana"))[1] as RecapTask.Pay).eventPlayerId)
        assertEquals(listOf("Collect"), kinds(tasks(viewerName = "anab99", viewerNames = listOf("Ana"), payerName = "Ana", myMvpComplete = true,
            payments = listOf(row("Ana", "pending", 5.0, true), row("Rui", "pending")))))
        assertEquals(listOf("Mvp", "Pay"), kinds(tasks(viewerNames = emptyList())))
    }

    @Test fun `the collector has nothing to do once everyone paid`() =
        assertEquals(emptyList<RecapTask>(), tasks(viewerName = "Maria", payerName = "Maria", myMvpComplete = true, allPaid = true,
            payments = listOf(row("Ana", "paid"), row("Maria", "paid", 5.0, true))))

    @Test fun `an admin who did not play may add the score but not vote`() {
        assertEquals(listOf("AddScore"), kinds(tasks(role = RecapRole.Absent, canManage = true, hasScore = false, viewerName = "Boss")))
        assertEquals(emptyList<RecapTask>(), tasks(role = RecapRole.Absent, canManage = true, hasScore = true, viewerName = "Boss"))
    }

    @Test fun `benched, absent and signed-out viewers have no tasks, nor does a game without a last game`() {
        assertEquals(emptyList<RecapTask>(), tasks(role = RecapRole.Benched, viewerName = "Bo"))
        assertEquals(emptyList<RecapTask>(), tasks(role = RecapRole.Absent, viewerName = "Bo", hasScore = false))
        assertEquals(emptyList<RecapTask>(), tasks(role = RecapRole.SignedOut, viewerName = null, hasScore = false))
        assertEquals(emptyList<RecapTask>(), tasks(hasLastGame = false, hasScore = false))
    }

    // ── scoreSummary ──────────────────────────────────────────────────────────
    private val words = object : RecapWords {
        override fun scoreMissing() = "No score yet"
        override fun draw() = "It was a draw"
        override fun teamWon(team: String) = "$team won"
        override fun youWon() = "You won"
        override fun youLost() = "You lost"
        override fun pointsThisSeason(delta: String, one: Boolean) = "$delta ${if (one) "point" else "points"} this season"
    }

    private fun sum(hasScore: Boolean = true, one: Int? = 5, two: Int? = 3, team: Int? = 0, delta: Int? = 143) =
        scoreSummary(ScoreSummaryInput(hasScore, one, two, "Shadow Foxes", "Blue Lions", team, delta), words)

    @Test fun `says the viewer won with the season points`() = assertEquals("You won \u00b7 +143 points this season", sum())

    @Test fun `says the viewer lost with a real minus sign`() = assertEquals("You lost \u00b7 \u221248 points this season", sum(team = 1, delta = -48))

    @Test fun `omits the points when the game did not count or nothing moved`() {
        assertEquals("You won", sum(delta = null))
        assertEquals("You won", sum(delta = 0))
    }

    @Test fun `names the winning team for someone who did not play`() {
        assertEquals("Shadow Foxes won", sum(team = null, delta = null))
        assertEquals("Blue Lions won", sum(team = null, one = 1, two = 2))
    }

    @Test fun `a draw says draw, with points only for a player`() {
        assertEquals("It was a draw \u00b7 +143 points this season", sum(one = 2, two = 2))
        assertEquals("It was a draw", sum(one = 2, two = 2, team = null))
    }

    @Test fun `a missing or half-filled score says so`() {
        assertEquals("No score yet", sum(hasScore = false, one = null, two = null))
        assertEquals("No score yet", sum(two = null))
    }

    @Test fun `one point is not points`() {
        assertEquals("You won \u00b7 +1 point this season", sum(delta = 1))
        assertEquals("You lost \u00b7 \u22121 point this season", sum(team = 1, delta = -1))
    }

    @Test fun `the strip says an outcome only when it concerns the viewer`() {
        assertEquals("You won", stripOutcome(0, "You won"))
        assertNull(stripOutcome(null, "Shadow Foxes won"))
    }

    // ── recapDelightMoment / recapAddGamesPromptVisible (#2381) ───────────────
    private fun delight(
        counted: Boolean = true, tierBefore: Int = 2, tierAfter: Int = 2, place: Int = 2, placeBefore: Int? = 3,
    ) = recapDelightMoment(counted, tierBefore, tierAfter, place, placeBefore)

    @Test fun `the delight moment is a counted tier-up or overtake, and nothing else`() {
        assertTrue(delight(tierAfter = 3))
        assertTrue(delight()) // Place 3 → 2, same tier
        assertTrue(!delight(placeBefore = 2))
        assertTrue(!delight(place = 4))
        assertTrue(!delight(placeBefore = null))
        assertTrue(!delight(place = 0)) // a Place-less older server
        assertTrue(!delight(counted = false, tierAfter = 5))
    }

    private fun promptVisible(
        expanded: Boolean = true, role: RecapRole = RecapRole.Played, suggestAddGames: Boolean = true,
        delight: Boolean = true, dismissedUntilMs: Long = 0L, nowMs: Long = 1_000L, dismissedThisSession: Boolean = false,
    ) = recapAddGamesPromptVisible(
        RecapAddGamesPromptInput(expanded, role, suggestAddGames, delight, dismissedUntilMs, nowMs, dismissedThisSession),
    )

    @Test fun `the recap growth prompt shows only expanded, for a flagged player at the delight moment, outside the cooldown`() {
        assertTrue(promptVisible())
        assertTrue(!promptVisible(expanded = false))
        assertTrue(!promptVisible(role = RecapRole.SignedOut))
        assertTrue(!promptVisible(role = RecapRole.Absent))
        assertTrue(!promptVisible(suggestAddGames = false)) // an older server defaults to false
        assertTrue(!promptVisible(delight = false))
        assertTrue(!promptVisible(dismissedThisSession = true))
        assertTrue(!promptVisible(dismissedUntilMs = 1_001L)) // still inside the 30-day cooldown
        assertTrue(!promptVisible(dismissedUntilMs = 1_000L)) // the cooldown ends after this instant
        assertTrue(promptVisible(dismissedUntilMs = 999L)) // cooldown elapsed: may return
    }

    // ── buildResultShareText ──────────────────────────────────────────────────
    @Test fun `share text carries the score, the season line and the url`() {
        assertEquals(
            "Shadow Foxes 5\u20133 Blue Lions\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1",
            buildResultShareText("Shadow Foxes", 5, "Blue Lions", 3, "Spring: +3 RP \u00b7 Gold \u00b7 #2", "https://x.dev/events/e1"),
        )
    }

    @Test fun `share text drops the season line until the score exists`() {
        assertEquals(
            "Shadow Foxes \u2013\u2013\u2013 Blue Lions\nhttps://x.dev/events/e1",
            buildResultShareText("Shadow Foxes", null, "Blue Lions", null, "Spring: +3 RP", "https://x.dev/events/e1"),
        )
    }

    // ── boundary, hasRecappableGame ───────────────────────────────────────────
    @Test fun `the boundary is 6h before the next kickoff, then null once passed or never`() {
        assertEquals(far - RECAP_HIDE_BEFORE_KICKOFF_MS, nextRecapBoundary(now, far, hasLastGame = true, weekly = true))
        assertNull(nextRecapBoundary(now, now + 2 * hour, hasLastGame = true, weekly = true))
        assertNull(nextRecapBoundary(now, far, hasLastGame = true, weekly = false))
        assertNull(nextRecapBoundary(now, null, hasLastGame = true, weekly = true))
        assertNull(nextRecapBoundary(now, far, hasLastGame = false, weekly = true))
    }

    @Test fun `only a played game can be recapped`() {
        assertTrue(!hasRecappableGame(null))
        assertTrue(hasRecappableGame("played"))
        assertTrue(!hasRecappableGame("cancelled"))
    }
}
