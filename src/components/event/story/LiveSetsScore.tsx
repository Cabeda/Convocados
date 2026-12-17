import { useEffect, useRef, useState } from "react";
import { Alert, Box } from "@mui/material";
import { TennisScoreBand } from "../HistoryCardFull";
import { hasCompletedMatch, matchScoreFromSets, type SetScore } from "~/lib/scoring";
import { useT } from "~/lib/useT";

export type LiveSetsScoreValue = { scoreOne: number | null; scoreTwo: number | null; scoreSets: SetScore[] | null };
/** The live Game's set list: +/- per set and tiebreak, saved on every tap through the #1480 write path. */
export function LiveSetsScore({ eventId, teamOneName, teamTwoName, scoreSets, canScore, onChange, beginWrite }: {
  eventId: string; teamOneName: string; teamTwoName: string; scoreSets: SetScore[];
  canScore: boolean; onChange: (score: LiveSetsScoreValue) => void; beginWrite: () => () => void;
}) {
  const t = useT();
  const [sets, setSets] = useState<SetScore[]>(scoreSets);
  const setsRef = useRef(sets);
  const confirmed = useRef(scoreSets);
  const [error, setError] = useState(false);
  // Whole-list writes must reach the server in tap order; a read-then-write pair would drop a tap.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const incoming = JSON.stringify(scoreSets);
  useEffect(() => {
    const next = JSON.parse(incoming) as SetScore[];
    confirmed.current = next;
    setsRef.current = next;
    setSets(next);
  }, [incoming]);
  const save = (next: SetScore[]) => {
    const end = beginWrite();
    queue.current = queue.current.then(async () => {
      try {
        const res = await fetch(`/api/events/${eventId}/live-score`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scoreSets: next }) });
        if (!res.ok) throw new Error("live sets score");
        onChange((await res.json()) as LiveSetsScoreValue);
      } catch {
        setError(true);
        setsRef.current = confirmed.current;
        setSets(confirmed.current);
      } finally { end(); }
    });
  };
  const change: React.Dispatch<React.SetStateAction<SetScore[]>> = (action) => {
    const next = typeof action === "function" ? action(setsRef.current) : action;
    setsRef.current = next;
    setSets(next);
    setError(false);
    save(next);
  };
  const fallback = hasCompletedMatch(sets) ? matchScoreFromSets(sets) : null;
  return (
    <Box data-testid="live-sets-score" sx={{ mt: 2 }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{t("somethingWentWrong")}</Alert>}
      <TennisScoreBand
        teamOneName={teamOneName} teamTwoName={teamTwoName} scoreSets={sets}
        fallbackScoreOne={fallback?.teamOne ?? null} fallbackScoreTwo={fallback?.teamTwo ?? null}
        canEdit={canScore} onChange={change}
        setLabel={t("scoreSetLabel")} addSetLabel={t("addScoreSet")} tiebreakLabel={t("tiebreakLabel")}
      />
    </Box>
  );
}
