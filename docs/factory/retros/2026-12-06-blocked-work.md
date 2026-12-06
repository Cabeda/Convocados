# Blocked-work audit, 6 December 2026

Mission: let the owner make actual decisions without diagnosing routine machine failures.

The audit covered all 21 open issues carrying `factory:blocked`, all four open
PRs, and explicit dependency/defer text in the remaining open issues. Evidence
was checked against main `672bdb600e99c2baeb8a2848987b6ca9fe00f6f6`, issue
comments, earlier reviews and full job logs. Individual recovery notes live on
the issues; #2164 tracks this reporting correction. Queueing is not delivery.

## Findings and disposition

| Work | Actual blocker | Recovery |
| --- | --- | --- |
| #1976, #1775, #1771, #1746, #1718, #1715 | Old cross-spawn advisory, fixed by #1982 | Recover retained patches on current main, preserve previous review findings, run fresh gates |
| #1759, #1756, #1722, #1717, #1692 | Unattended `/tmp/*` permission prompt followed by 110-minute timeout | Current pinned V2 factory profile, checkout-local scratch, bounded recovery; #1717 needs an owner-directed workflow PR |
| #1772 | Installer failed before model execution; owner had already chosen all options | Implement the recorded choice in review-sized slices |
| #1798 | Deadline omission fixed by #1854; later installer failure | Narrow to unfinished atomic writer criterion |
| #1780 | Mirror shipped in #2002; old acceptance conflicts with current revival behavior | Preserve the newer contract; verify history, cancellation and drift invariants |
| #1754 | Original banner removed by recap redesign | Reproduce a current residual cost-contract failure before changing anything |
| #1751 | False anonymous-join premise; old UI removed | Close obsolete issue; preserve intentional anonymous self-add |
| #1480 | Agreed live-score slice shipped in #2019/#2062 | Close delivered umbrella; retain #1983/#2063 follow-ups |
| #1388 | Stakes module shipped in #1379 before issue creation | Close duplicate |
| #1037 | Factory cannot edit workflows; commit-back intent already recorded | Owner-directed workflow preparation, not another denied model run |
| #1973 | External Uptime Kuma configuration, not repository code | Authenticate to the discovered dashboard, change monitor #3, read back settings |
| #2159 | PR #2094 merged; suggested default-setup path-filter control unsupported | Owner approved advanced-setup preparation; settings cutover awaits validated plan |
| PR #2112 | Name validation and inaccurate evidence, with prior failed repairs | Existing owner resume; technical repair and fresh exact-head checks |
| PR #2124 | Scope tracking/body publication and retained code repair | Slice #2162 and remainder #2163; corrected body; publish only validated work |
| PR #2150 | Finance authorization is an owner merge category | Owner already approved; retain quality and merge checks |
| PR #2096 | Dependency branch conflicts | Reconcile branch; fresh checks/review and existing dependency merge policy |
| #1983, #1441, #1409 | Delivered prerequisites still described as missing | Correct dependency text; split implementation where needed |
| #1451, #1446, #1444 | Explicit owner deferrals | Preserve recorded sequencing; these are not unanswered questions |

Focused verification on the audit baseline: 103 stakes/anonymous-join/reschedule
tests and 17 live-score/stakes API tests passed. This does not establish that
the remaining technical fixes are complete or that a resumed run will pass.

## Why the escalation failed

`factory:blocked` and `needs-human` carry hold semantics, not a diagnosis. The
decision notifier nevertheless told every held item that the owner owed a
decision. A successful process exit with `status=blocked` is also ambiguous:
agents use that state for failed gates and unavailable tools. Workflow-level
success masked model timeouts because the failed step was retained and reported
under `continue-on-error`. Reading only failed-job logs missed the cause.

The system also lacked a terminal disposition for obsolete findings and did not
invalidate historical dependency holds when the shared remediation landed.
Saved work was repeatedly treated as a fresh product question; previous review
findings and later shared-seam changes were easy to lose during recovery.

## Prevention and limits

- Trusted delivery reports distinguish technical failure, explicit owner choice
  and unclassified legacy holds. Only a successful blocked handoff with bounded
  `owner-question.json` question/recommendation fields requests a decision.
  This is a reporting contract, not authorization to change policy.
- The repair workflow retains the actual agent step outcome for that report.
  Failure/cancellation cannot become a product decision merely because a partial
  handoff file survived. Regression tests exercise shell packaging and the CLI.
- Decision and weekly-nudge messages no longer infer a missing decision from a
  label. Registered bot identities do not count as human replies.
- No hold is automatically removed by classification. Attempt limits,
  authenticated resume, repair-generation checks, signed review and merge
  authority remain unchanged. No advisory is waived and no gate is weakened.
- #2116 owns bounded validation-only recovery from retained artifacts. #2117
  owns per-lens completion/effective permission proof. #2152 owns richer GitOps.
  A future retry controller must bind a technical reason and dependency fix to
  a specific generation rather than reset budgets whenever a run fails.
- A stale issue must first reproduce against current main. Successful
  superseded/no-change verification should close or narrow it, not ask the owner
  the same settled question. Settings proposals must be checked against the
  provider's supported API/UI before being presented as executable instructions.
