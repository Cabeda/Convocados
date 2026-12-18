# Account credential linking and cross-account merge

Users can attach multiple **Credentials** (password, Google) to one **User**; Primary email never changes via OAuth. Google sign-in with no email match still creates a new account (Gmail becomes its Primary email) — splits are possible and recovered by an explicit **merge**: linking a Google credential that already owns a different User absorbs that User into the current session User (interstitial confirm required; transfer all foreign keys; unique collisions and singleton prefs resolve to the survivor; absorbed sessions hard-logout; absorbed Primary email is freed — the Google `sub` is the identity tie-point, not the email). Same-email Google sign-in auto-links silently. Unlink is blocked only when it is the sole Credential. Passkeys are the passwordless sign-in path (#2326); magic-link sign-in was removed in #2326 and never wrote a revocable Credential row.

## Considered Options

- Abort Google sign-in on email mismatch and force "sign in with password first, then link" — rejected: no recovery path when the user only knows the Google identity; creating-then-merging covers both entry orders.
- Match/merge on email string — rejected: Proton primary and Gmail Google account never share an email; `Account (issuer, accountId)` unique is the real key.
- Field-level merge on collisions (combine follow mutes, sum wallet) — rejected: collisions are rare (two half-accounts of one person); survivor-wins is deterministic and testable.
- Keep absorbed email reserved to block re-registration — rejected: once the Google credential is linked, sign-in hits the credential row, not email lookup; freeing the email is safe.

## Consequences

- Merge is irreversible and deletes a User row — the interstitial confirm (ADR decision, not optional UX polish) is the safety gate.
- Web (`UserProfilePage`) and Android (`ProfileScreen`) ship link/unlink UI in the same PR or an explicitly linked follow-up (platform parity rule).
- `Account @@unique([issuer, accountId])` remains the invariant that forces the merge path on a second link attempt.
- Passwordless sign-in is via passkeys (#2326): magic link added an email round-trip no method needed, so it was removed everywhere. It never wrote a Credential row, so accounts, sessions and the schema are untouched — no migration (#2326).
- Player identity is name-keyed (ADR 0016: `EventPlayer` / `PlayerRating` / `Player` are `@@unique([eventId, name])`, and `GameHistory.teamsSnapshot` stores names), so repointing `userId` alone leaves the absorbed player as a separate person in stats and rankings. A merge therefore also **collapses the absorbed user's per-event player names into the survivor's** — the survivor's existing name for that event, or their account name when they have no player row there — rewriting historical snapshots and denormalized `MvpVote` / `TeamMember` names, reassigning game-scoped children, and recalculating ELO. `mergePlayerIdentity` is shared with the per-event `merge-player` admin action.
- Merges performed before this behaviour are repaired automatically on deploy: the `backfill_merged_player_identity` migration enqueues a one-shot `backfill_merged_identity` scheduler job that collapses the split identities and rebuilds the affected ELO. The same repair can be run manually with `npm run db:backfill:merged-identity` (dry run by default; `--apply` to write).
