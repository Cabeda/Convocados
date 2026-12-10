# Match-day design system pilot

Use one featured match, with a large kickoff time and one next step. The home cards open Match Detail: the home feed does not carry the viewer's RSVP, access, or payment-gate state. Detail still owns those decisions. Invitations keep their existing priority.

- Edit `src/theme/match-day.json` for the brand colors and match-day surface roles shared by web and Android. The web theme imports it, and `node scripts/sync-match-day-tokens.mjs` regenerates the Kotlin adapter in Android's existing `:design-system` module. The web test suite checks that the generated file is current.
- Use the existing story numeral roles (Barlow Condensed) for kickoff and scores. Keep body text, focus, layout, and touch targets native to MUI or Compose. Do not copy component trees across platforms.
- This draft pilots the home hierarchy on web and Android, and groups Android's existing kickoff, live score and RSVP. The web event story and Wear layouts are unchanged. Before rollout, exercise signed-in and guest entry, waits and declines, payment-gated joins, offline and failed RSVP, large text, screen readers and light/dark on compact and wide layouts.
