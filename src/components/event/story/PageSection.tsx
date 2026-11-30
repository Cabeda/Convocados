import type { ComponentProps, ReactNode } from "react";
import { Box } from "@mui/material";

/**
 * The page's one rhythm. The sections of the event page sit 24px apart (the page's own gap); a section that
 * opens a new part of the story ("Next game", "Play again?") sits 32px from the one before it ("major"), and a
 * section inside another ("Teams" in the Next game block) sits 32px under what is above it ("nested").
 * Every section is a named region: pass `aria-labelledby` (a heading inside it) or `aria-label`.
 */
/** 900px at the default text size, in em so that larger text in the browser's settings makes it wider. The event page's two columns start here. */
export const TWO_COLUMNS = "@media (min-width: 56.25em)";

export type SectionGap = "page" | "major" | "nested";

export const SECTION_SPACING: Record<SectionGap, number> = { page: 0, major: 1, nested: 4 };

type Props = Omit<ComponentProps<typeof Box>, "component" | "children"> & { gap?: SectionGap; children: ReactNode };

export function PageSection({ gap = "page", sx, children, ...rest }: Props) {
  return (
    <Box component="section" data-gap={gap} sx={{ mt: SECTION_SPACING[gap], ...(sx as object) }} {...rest}>
      {children}
    </Box>
  );
}

/**
 * Where the Next game block's two halves sit on the event page's grid (see EventPage): `next` is the date, the viewer's answer
 * and the ways to add people; `roster` is the line-up or teams, the bench and who is invited. Below a tablet they stack in that
 * order, 32px apart; from `md` the roster is the right column. The DOM order is the reading order at every width.
 */
export const nextArea = { gridArea: "next", minWidth: 0 } as const;
export const rosterArea = {
  gridArea: "roster", minWidth: 0, mt: SECTION_SPACING.nested, [TWO_COLUMNS]: { mt: 0 },
  // The area's own margin (phone) or the grid row (desktop) is the whole gap above its first section: that section adds none, and the
  // live-region before it (never seen) does not count. Without this the phone had 64px between "You're in" and "Teams".
  "& > [data-gap=nested]:first-of-type": { mt: 0 },
} as const;
