/**
 * The event page's one type scale and one spacing scale, for every stage of the story (recap, game day, line-up,
 * teams, play again). A component picks a ROLE; it does not pick a size. `src/test/storyTypeScale.test.ts` fails the
 * build when a story component sets a raw `fontSize`.
 *
 * Text roles (rem, weight, line-height) — two weights only, 400 and 700:
 *   title    1.5 → 1.75 / 700 / 1.15   the one h1: the game's name
 *   lead     1.1875 / 700 / 1.3        a statement the card turns on ("You're in", "Play again?"), a primary button's label
 *   section  1.0625 / 700 / 1.3        every section label and card title ("Line-up", "Teams", "Bench", the recap's result)
 *   body     1.0625 / 400 / 1.4        names, sentences
 *   label    1 / 700 / 1.25            a button, a name's tag, a bold line under a title
 *   caption  1 / 400 / 1.4             what a thing is: the address, hints, meta (always `text.secondary`: see `muted`)
 *   fine     0.875 / 400 / 1.4         a note under a caption; pills and chips
 * Display roles (Barlow Condensed numerals, tabular): the figures people read at a glance.
 *   display.xl 3.25 → time of the game       display.lg 4.5 → score steppers      display.md 2.25 → date numeral, count
 *   display.sm 1.25 → team names, list numbers, "/16"
 */
export const NUMERAL_FONT = '"Barlow Condensed", "Arial Narrow", sans-serif';

export const typo = {
  title: { fontSize: { xs: "1.5rem", sm: "1.75rem" }, fontWeight: 700, lineHeight: 1.15 },
  lead: { fontSize: "1.1875rem", fontWeight: 700, lineHeight: 1.3 },
  section: { fontSize: "1.0625rem", fontWeight: 700, lineHeight: 1.3 },
  body: { fontSize: "1.0625rem", fontWeight: 400, lineHeight: 1.4 },
  label: { fontSize: "1rem", fontWeight: 700, lineHeight: 1.25 },
  caption: { fontSize: "1rem", fontWeight: 400, lineHeight: 1.4 },
  fine: { fontSize: "0.875rem", fontWeight: 400, lineHeight: 1.4 },
} as const;

const numerals = { fontFamily: NUMERAL_FONT, fontVariantNumeric: "tabular-nums", fontWeight: 700 } as const;

export const display = {
  xl: { ...numerals, fontSize: "min(3.25rem, 14vw)", lineHeight: 1 },
  lg: { ...numerals, fontSize: "4.5rem", lineHeight: 1 },
  md: { ...numerals, fontSize: "2.25rem", lineHeight: 1 },
  sm: { ...numerals, fontSize: "1.25rem", lineHeight: 1.2 },
} as const;

/** The scoreboard's numerals: the big card and the strip are the same element at two sizes (see Scoreboard). */
export const SCORE_BIG = 4.5;
export const SCORE_SMALL = 2;
export const scoreSize = (small: boolean) => ({ fontSize: `${small ? SCORE_SMALL : SCORE_BIG}rem` });

export const scoreDash = (small: boolean) => ({ fontSize: small ? "1.5rem" : "3rem" });

/** The one quiet colour of the page: every caption, hint and meta line. (No `text.disabled`, no opacity-faded greys.) */
export const muted = { color: "text.secondary" } as const;

/** Icon glyph sizes, so an icon is never sized by a stray number. */
export const icon = { sm: { fontSize: "1.125rem" }, md: { fontSize: "1.25rem" }, lg: { fontSize: "1.375rem" } } as const;

/**
 * Spacing steps, in MUI units (8px): `tight` between a label and its value, `related` between neighbours,
 * `group` between a group and its caption, `block` between two blocks of a section, `section` between two sections.
 */
export const space = { tight: 0.5, related: 1, group: 2, block: 3, section: 4 } as const;
