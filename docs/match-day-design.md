# Match-day design standard

Each view should make the next useful action clear. On Home, feature one match with a prominent kickoff and one next step. Invitations keep their existing priority. Match Detail owns RSVP, access and payment decisions.

## Tokens and layout

- Edit `src/theme/match-day.json` for the brand colors, surfaces and shared card measurements. Run `node scripts/sync-match-day-tokens.mjs` to update the Kotlin adapter in Android's `:design-system` module. The web tests check that it is current.
- `src/theme/design-system.json` is the canonical inventory of every tracked web page, state, redirect and React component, every Android and Wear production screen and shared component, and the `:design-system` sources. Run `node scripts/sync-design-system-catalog.mjs` after editing it to regenerate `DesignSystemCatalog.kt`; the registry test fails when a page, screen or component exists on disk without an entry, when the generated catalog drifts, or when a captured web route is no longer registered. `scripts/screenshots.ts` reads its web pages, states and redirects from this registry.
- Use the feature surface and Barlow Condensed numeral roles for the kickoff and scores. Use the regular outlined card for game listings, with a quiet sport label, a wrapping title and metadata, availability in the footer and a clear action. Apply colors through MUI and Compose roles so the same choices work in light and dark.
- Use the card radius, inset, gap, minimum column and touch-target tokens. Use explicit CSS units for token values in MUI `sx` so MUI does not multiply the radius by the theme's shape value. In Compose, apply the shared measurements in dp.
- Adapt to the width available to the content. Web grids use a minimum item measure and drop columns as space runs out. Android lists and detail panes measure their own constraints so the same screen can sit beside another pane, fill an unfolded phone, or fill a tablet. Keep prose and settings at a readable width, and let controls or metadata wrap as labels grow. Keep genuinely wide tables and code samples independently scrollable.
- Keep one meaningful heading per screen, a visible focus treatment, and a distinct accessible name for repeated actions. Use visible status text for availability or errors. Wear uses Material theme roles, the current font scale and `RoundSafeLayout` to protect content from the bezel.

## Render and review

Use a disposable local database with synthetic data. The capture script reads the registered Astro pages and states from `src/theme/design-system.json`, resolves dynamic routes against seeded records, and lists redirects in its manifest. It also captures the public table and map, password sign-in, quick create, archived notifications, invite states and settlement tabs.

```sh
ADMIN_EMAIL=demo@convocados.app PORT=4465 pnpm dev
# In another shell, from this worktree:
DATABASE_URL="file:$PWD/dev.db" pnpm db:seed
sqlite3 dev.db < scripts/seed-ui-review.sql
UI_REVIEW_URL=http://localhost:4465 pnpm screenshots
```

The default web matrix covers compact phone (320×740), phone (390×844), unfolded-width (673×841), tablet (840×900), short landscape (844×390) and desktop (1440×900), each in light and dark. Use `UI_REVIEW_DEVICES`, `UI_REVIEW_THEMES` and `UI_REVIEW_ROUTES` for comma-separated subsets. `UI_REVIEW_DIR` and `UI_REVIEW_DB` override the default output and database paths. Check the per-profile manifests for unfinished requests, route changes, client errors, document overflow and missing map content. The unfolded-width profiles represent available layout space. The capture fails when a manifest entry has a non-200 status, page errors, loading chrome, a redirected path, missing map markers or any horizontal document overflow. Use device tests for an actual hinge or posture change.

Review images from the real screen or a production content renderer with deterministic state. Record which sizes and states each reviewer saw, including missing fixtures and captured error or empty states. Use the same input data and size for before/after screenshots. Inspect affected layouts on both themes and run the applicable regression tests before updating the single PR.

Android uses the existing Roborazzi runner. `ProductionRouteReviewTest` renders every catalogued production destination (including MapPicker and the profile-photo cropper) across compact, phone, unfolded-window, tablet, landscape and desktop-window widths in both themes during the normal unit-test run, failing when an expected screen anchor is missing. Set `CONVOCADOS_ANDROID_REVIEW_DIR` outside the repository and run `./gradlew :app:recordRoborazziDebug --tests "*ProductionRouteReviewTest"` to write review images without touching tracked goldens. Wear requires round and square verification, including small round and large-font stress cases. See [CODING_STANDARDS.md](../CODING_STANDARDS.md) for recording and verification commands.
