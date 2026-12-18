import { useEffect, useRef, useState, type SetStateAction } from "react";
import { Alert, Box } from "@mui/material";
import { useT } from "~/lib/useT";
import { matchScoreFromSets, type SetScore } from "~/lib/scoring";
import { TennisScoreBand } from "~/components/HistoryCardFull";
import { Scoreboard } from "./Scoreboard";

export type LiveSetsScoreValue = { scoreOne: number | null; scoreTwo: number | null; scoreSets: SetScore[] | null };

/**
 * The live set list for tennis/padel on the event page. Every tap writes the whole list through
 * the same live `Game` seam as single-number scoring; writes are chained so two fast taps cannot
 * land out of order, and a failure is visible instead of silently losing the tap.
 */
export function LiveSetsScore({ eventId, teamOneName, teamTwoName, scoreSets, canScore, onChange, beginWrite }: {
  eventId: string; teamOneName: string; teamTwoName: string; scoreSets: SetScore[] | null;
  canScore: boolean; onChange: (score: LiveSetsScoreValue) => void; beginWrite: () => () => void;
}) {
  const t = useT();
  const [sets, setSets] = useState<SetScore[]>(scoreSets ?? []);
  const setsRef = useRef(sets);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const [error, setError] = useState(false);

  // A poll or an event reload can bring a fresher list; adopt it when no local write is waiting.
  useEffect(() => {
    setsRef.current = scoreSets ?? [];
    setSets(scoreSets ?? []);
  }, [scoreSets]);

  const save = (next: SetScore[]) => {
    if (!canScore) return;
    setError(false);
    const end = beginWrite();
    chain.current = chain.current.then(async () => {
      try {
        const res = await fetch(`/api/events/${eventId}/live-score`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scoreSets: next }) });
        if (!res.ok) throw new Error("live score");
        const body = (await res.json()) as LiveSetsScoreValue;
        onChange(body);
        setsRef.current = body.scoreSets ?? next;
        setSets(setsRef.current);
      } catch {
        setError(true);
      } finally {
        end();
      }
    });
  };
  const change = (action: SetStateAction<SetScore[]>) => {
    const next = typeof action === "function" ? action(setsRef.current) : action;
    setsRef.current = next;
    setSets(next);
    save(next);
  };

  const won = matchScoreFromSets(sets);
  return (
    <Box data-testid="live-sets-score" sx={{ mt: 2 }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{t("somethingWentWrong")}</Alert>}
      <Scoreboard teamOneName={teamOneName} teamTwoName={teamTwoName} scoreOne={won.teamOne} scoreTwo={won.teamTwo} compact={false} />
      <TennisScoreBand
        teamOneName={teamOneName}
        teamTwoName={teamTwoName}
        scoreSets={sets}
        fallbackScoreOne={null}
        fallbackScoreTwo={null}
        canEdit={canScore}
        onChange={change}
        setLabel={t("scoreSetLabel")}
        addSetLabel={t("addScoreSet")}
        tiebreakLabel={t("tiebreakLabel")}
      />
    </Box>
  );
}
