# CodeQL advanced setup: staged preparation

Issue #2159 records Cabeda's approval to prepare this migration, not to change
security settings before the replacement is validated. The current default
setup and all branch rules stay active during preparation.

## Preserved contract

The actual existing analyses are `actions`, `javascript-typescript` and `python`,
with default queries, remote threats, no path exclusions, weekly scans and
standard runners. JavaScript/TypeScript API aliases do not require duplicate
scans. Required `Analyze (javascript-typescript)` remains bound to GitHub Actions
App 15368; CI, PR Links Issue, Factory Review and code-scanning severity rules
are unchanged. Swift scanning is separate work.

`java-kotlin` is the fourth leg, and the only one that is compiled rather than
read. `build-mode: none` extracts Java only, so on a Kotlin-only Android app it
finds no code at all and reports "No Java/Kotlin code found" — the failure that
kept `android-app/` unscanned. It therefore uses `build-mode: manual` and runs
`:app:assembleDebug :wear:assembleDebug` between `init` and `analyze`, with the
same placeholder `google-services.json` and `local.properties` the CI Android
jobs write. A leg that has to compile cannot be reasoned about statically: read
`Analyze (java-kotlin)` on the head before trusting it.

## Preparation and proof

1. Merge the reviewed dormant workflow. `CODEQL_ADVANCED_ENABLED` must remain
   absent/false. On [preparation run 47637111211](https://github.com/Cabeda/Convocados/actions/runs/47637111211),
   GitHub displayed the skipped scan job's raw name expression, rather than a
   formatted `CodeQL inactive (<language>)` label; the skipped validation job
   likewise retained its template. These names are not the required
   `Analyze (javascript-typescript)` context. The template assertion in the
   regression test protects that distinction; only a running scan can prove
   the final rendered Analyze name and its actual analysis result.
2. Dispatch `CodeQL advanced` with mode `validate`. All three languages must
   extract and analyze successfully using the pinned action. The validation job
   has no security-events write permission and uses literal `upload: never` and
   `upload-database: false`; SARIF is retained only as an Actions artifact.
   `upload: false` is a legacy failure-only upload mode and is not appropriate.
3. Record run URL, event/workflow/source SHA and the three SARIF artifacts.
   Read back default setup as configured and confirm no advanced Code Scanning
   upload occurred. Static tests are not a successful live scan.
4. GitHub documents suppression of existing advanced workflows under default
   setup. If it suppresses this validation, keep default enabled and validate
   the pinned CodeQL CLI without upload in a separate environment. Do not
   disable the working scanner merely to obtain a green preparation run.
5. Present this concrete evidence and the following cutover/rollback sequence
   to Cabeda for confirmation. Preparation approval alone does not arm it.

## Owner-confirmed cutover

Disable default setup using the supported advanced-setup flow; read back API
state exactly `not-configured`. Arm `CODEQL_ADVANCED_ENABLED=true` and dispatch
mode `scan` for current main. The owner-authorized setup path performs this
administration read; workflow tokens cannot read that endpoint. No administrative token is passed to PR jobs.
GitHub rejects advanced uploads while default setup is configured; a failed
upload cannot satisfy the required successful analysis check. Verify successful
processed analyses for all three languages/categories and the intended commit.

Refresh a harmless wrapper-only PR through normal branch-update/review paths.
Verify a real successful required JS/TS check from App 15368 on its current head
and a corresponding analysis, without changing or bypassing branch rules. A
manual main dispatch that checks out a PR SHA does not attach its checks to that
PR; use the PR event/ref and verify check/run/analysis provenance.

If production fails, retain diagnostics, disarm the variable, restore saved
default settings (same languages/default suite/remote/weekly/standard), and
verify a fresh default scan. Recheck workflow registration state before another
attempt; default setup can disable advanced workflows. Do not delete alert
origins or weaken required checks as automatic cleanup.

References: [default setup customization](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/manage-your-configuration/edit-default-setup),
[dual-workflow restriction](https://docs.github.com/en/code-security/reference/code-scanning/troubleshoot-analysis-errors/two-codeql-workflows),
[pinned upload policy](https://github.com/github/codeql-action/blob/915412ff23e8b7659517e607487dbeae018f2934/analyze/action.yml).
