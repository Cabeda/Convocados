import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Box, Button, Typography, useMediaQuery } from "@mui/material";
import ShuffleIcon from "@mui/icons-material/Shuffle";
import { useLocale } from "~/lib/useT";
import { drawGate, drawStep, showRatings, teamTitle, viewerTeamIndex } from "~/lib/teamsView";
import { findSelfRosterRow, type EventPermissions } from "~/lib/eventView";
import { TeamField } from "../../TeamField";
import type { EventData } from "../types";
import { DrawDialog } from "./DrawDialog";
import { SectionHead } from "./Lineup";
import { PageSection } from "./PageSection";
import { StakesSheet } from "./StakesSheet";
import { TeamColumns } from "./TeamColumns";
import { EASE, controlBorder, motion, srOnly, tappable } from "./styles";
import { useTeamsReveal } from "./useTeamsReveal";
import { useTeamsState } from "./useTeamsState";
import { muted, typo } from "./typeScale";

const CALM = "@media (prefers-reduced-motion: reduce)";

interface Props {
  event: EventData;
  perms: EventPermissions;
  viewer: { id: string; name: string } | null;
  refetch: () => Promise<void>;
  notify: (message: string) => void;
  /** How many are in the lineup (not on the bench). */
  count: number;
  /** Per-person options for a name in a team column. */
  rowOptions?: ComponentProps<typeof TeamColumns>["rowOptions"];
  /** What follows the teams (or, before there are any, follows the line-up): add a friend, the bench, who is invited. It sits before the organizer's draw button. */
  children?: ReactNode;
  /** The organizer's other quiet actions (Manage lineup): they share a row with the draw button. */
  adminActions?: ReactNode;
}

/**
 * Teams for the next game, flat inside the Next game block. Rendered only while the game is open or being played:
 * between a weekly game's end and its reset the teams are still the finished game's, and this block is not drawn.
 * Once they exist the teams ARE the roster, grouped, and take the line-up's place: the page never lists a name twice.
 * Players see the teams once they exist; the organizer also gets "Draw teams now" / "Draw again".
 */
export function TeamsBlock({ event, perms, viewer, refetch, notify, count, rowOptions, children, adminActions }: Props) {
  const { t } = useLocale();
  const isManager = perms.isOwner || perms.isAdmin;
  const teams = useTeamsState({ event, isManager, refetch, notify, failed: { teams: t("tbSaveFailed"), names: t("tbRenameFailed"), draw: t("somethingWentWrong") } });
  const matches = teams.matches;
  const hasTeams = !!matches && matches.length > 0;
  // The server's word decides when teams appear, not the copy this block keeps for a move in flight.
  const { reveal, announce } = useTeamsReveal(event.teamResults.length > 0);
  const pointerFine = useMediaQuery("(pointer: fine)");
  const [view, setView] = useState<"list" | "field">("list");
  const [step, setStep] = useState<"early" | "redraw" | null>(null);
  const [stakesOpen, setStakesOpen] = useState(false);
  const [renamed, setRenamed] = useState<string | null>(null);

  const row = findSelfRosterRow(event.players, viewer);
  const viewerTeam = useMemo(
    () => (matches ? viewerTeamIndex(matches.map((m) => ({ members: m.players })), event.players, viewer) : null),
    [matches, event.players, viewer],
  );
  const stakes = teams.stakes;
  const teamLabel = (name: string, index: number) => {
    const title = teamTitle(name, index);
    return title.custom ? title.name : t(index === 0 ? "tbTeam1" : "tbTeam2");
  };
  const ratings = showRatings({ ...event, isManager }) ? teams.ratings : undefined;
  const crews = useMemo(() => {
    // Only when the server sent stakes for this lineup, and only the people it put in a crew.
    if (!stakes.hasLineups || !stakes.data) return undefined;
    const map: Record<string, string | null> = {};
    for (const [name, crew] of Object.entries(stakes.crewMap)) if (crew?.crewName) map[name] = crew.crewName;
    return Object.keys(map).length > 0 ? map : undefined;
  }, [stakes.hasLineups, stakes.data, stakes.crewMap]);
  const positions = useMemo(() => {
    if (!event.positionsEnabled) return undefined;
    const map: Record<string, string | null | undefined> = {};
    for (const p of event.players) map[p.name] = p.position;
    return map;
  }, [event.positionsEnabled, event.players]);

  const gate = drawGate(count);
  const canDraw = perms.canEditSettings;
  const startDraw = () => {
    const next = drawStep({ hasTeams, count, max: event.maxPlayers });
    if (next === "now") void runDraw(event.balanced); else setStep(next);
  };
  const runDraw = async (balanced: boolean) => {
    setStep(null);
    setRenamed(null);
    await teams.draw(balanced);
  };

  const full = count >= event.maxPlayers;
  const status = renamed ?? (announce ? t("tbReady") : "");
  const outcomeTeams: [string, string] = [teams.names.one, teams.names.two];

  return (
    <>
      {/* Always there, so a screen reader hears the text when it arrives: a region that appears with its text is often missed. */}
      <Box role="status" aria-live="polite" data-testid="teams-announcement" sx={srOnly}>{status}</Box>
      {hasTeams && (
      <PageSection
        gap="nested" aria-labelledby="teams-heading"
        data-testid="teams" data-reveal={reveal ? "true" : undefined}
      >

        <Box
            sx={{
              display: "grid", gridTemplateRows: "1fr",
              ...(reveal ? {
                overflow: "hidden", animation: `tbUnfold 280ms ${EASE} both`,
                "@keyframes tbUnfold": { from: { gridTemplateRows: "0fr", opacity: 0 }, to: { gridTemplateRows: "1fr", opacity: 1 } },
                [CALM]: { animation: "none" },
              } : {}),
            }}
          >
            <Box sx={{ minHeight: 0 }}>
              <SectionHead
                id="teams-heading" title={t("tbTeams")} note={full ? undefined : t("tbDrawnEarly")}
                end={(
                  <Button
                    onClick={() => setView((v) => (v === "list" ? "field" : "list"))}
                    sx={{ minHeight: 44, mr: -1, px: 1.5, borderRadius: 999, textTransform: "none", ...typo.label, color: "text.primary", flex: "none", ...tappable }}
                  >
                    {view === "list" ? t("tbPitchView") : t("teamViewList")}
                  </Button>
                )}
              />
              {event.teamBalance && matches && matches.length === 2 && (
                <Typography data-testid="team-balance" sx={{ ...typo.label, ...muted, mt: -0.5, mb: 1 }}>
                  {`${teamLabel(matches[0].team, 0)} ${event.teamBalance.percent[0]}% · ${event.teamBalance.percent[1]}% ${teamLabel(matches[1].team, 1)}`}
                  {event.teamBalance.balanced && ` · ${t("tbBalanced")}`}
                </Typography>
              )}
              {view === "list" ? (
                <TeamColumns
                  matches={matches} viewerTeam={viewerTeam} viewerName={row?.name ?? null} canEdit={perms.canEditTeams} drag={pointerFine}
                  onResultChange={(next) => void teams.save(next)} shuffleKey={teams.shuffleVersion} reveal={reveal}
                  ratings={ratings} crews={crews} positions={positions} rowOptions={rowOptions}
                  onRename={perms.canEditSettings ? async (index, name) => {
                    if (await teams.rename(index, name)) setRenamed(t("tbRenamed", { name }));
                  } : undefined}
                />
              ) : (
                <Box sx={{ mt: 1 }}>
                  <TeamField
                    matches={matches} onResultChange={(next) => void teams.save(next)} shuffleKey={teams.shuffleVersion} ratingsMap={ratings}
                    sport={event.sport} canEdit={perms.canEditTeams}
                    drag={pointerFine} viewerTeam={viewerTeam} viewerName={row?.name ?? null} positions={positions}
                    crewMap={stakes.hasLineups ? stakes.crewMap : undefined} crewChipsByTeamIndex={stakes.crewChips}
                  />
                </Box>
              )}
              {stakes.data && (
                <Button
                  onClick={() => setStakesOpen(true)} aria-haspopup="dialog"
                  sx={{ mt: 0.5, ml: -1.5, minHeight: 44, px: 1.5, borderRadius: 999, textTransform: "none", ...typo.label, color: "text.secondary", ...tappable }}
                >
                  {t("stakesPreviewTitle")}
                </Button>
              )}
            </Box>
          </Box>

      </PageSection>
      )}
      {children}
      {canDraw && (
        <Box sx={{ mt: hasTeams ? 1 : 2 }}>
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 1 }}>
          <Button
            startIcon={<ShuffleIcon />} variant={hasTeams ? "text" : "outlined"} disabled={!gate.ok || teams.isDrawing} aria-busy={teams.isDrawing || undefined}
            aria-describedby={gate.ok ? undefined : "draw-reason"} onClick={startDraw}
            sx={{
              minHeight: 48, borderRadius: 999, textTransform: "none", ...typo.label, ...(hasTeams ? { color: "text.secondary", ml: -1 } : { color: "text.primary", borderColor: controlBorder }),
              ...motion("opacity", 120), ...tappable,
            }}
          >
            {hasTeams ? t("ngDrawAgain") : t("ngDrawNow")}
          </Button>
          {adminActions}
          </Box>
          {!gate.ok && <Typography id="draw-reason" data-testid="draw-reason" sx={{ ...typo.fine, ...muted, textWrap: "pretty" }}>{t("tbNeedTwo")}</Typography>}
        </Box>
      )}

      <DrawDialog
        step={step} count={count} canBalance={event.eloEnabled || event.balanced} balancedDefault={event.balanced}
        onClose={() => setStep(null)} onConfirm={(balanced) => void runDraw(balanced)}
      />
      <StakesSheet
        open={stakesOpen} onClose={() => setStakesOpen(false)} stakes={stakes} teamNames={outcomeTeams} viewerName={stakes.data?.viewerName ?? null}
        crewOf={(name) => crews?.[name]} stakeOf={(name) => stakes.stakeMap?.[name]}
      />

    </>
  );
}
