import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Alert, Box } from "@mui/material";
import { useT } from "~/lib/useT";
import { hasCompletedMatch, matchScoreFromSets, type SetScore } from "~/lib/scoring";
import { TennisScoreBand } from "../HistoryCardFull";

export type LiveSetsValue = {
  gameScoreSets: SetScore[] | null;
  gameScoreOne: number | null;
  gameScoreTwo: number | null;
};

/** The scalar board may show a result only when every set is won, as on the watch. */
function derived(sets: SetScore[]) {
  const score = hasCompletedMatch(sets) ? matchScoreFromSets(sets) : null;
  return { gameScoreOne: score?.teamOne ?? null, gameScoreTwo: score?.teamTwo ?? null };
}

/**
 * The live Game's set score for tennis/padel. Every tap writes the whole list on
 * the #1480 live-score path, under the same authority as a goal. The band is the
 * history band, so a set is won by exactly the same rule on every surface.
 */
export function LiveSetsScore({ eventId, teamOneName, teamTwoName, scoreSets, canScore, onChange, beginWrite }: {
  eventId: string; teamOneName: string; teamTwoName: string; scoreSets: SetScore[] | null;
  canScore: boolean; onChange: (value: LiveSetsValue) => void; beginWrite: () => () => void;
}) {
  const t = useT();
  const [sets, setSets] = useState<SetScore[]>(scoreSets ?? []);
  const [error, setError] = useState(false);
  const writes = useRef(0);
  const lastWrite = useRef(0);
  const syncedFrom = useRef(JSON.stringify(scoreSets ?? []));
  const first = useRef(true);

  // Somebody else's tap can arrive by poll; a read that began before our last
  // write ended is dropped, the same deal LiveScore gives a goal.
  useEffect(() => {
    const next = JSON.stringify(scoreSets ?? []);
    if (next === syncedFrom.current) return;
    syncedFrom.current = next;
    if (writes.current > 0 || Date.now() - lastWrite.current < 2500) return;
    setSets(scoreSets ?? []);
  }, [scoreSets]);

  const publish = useEffectEvent((next: SetScore[]) => {
    onChange({ gameScoreSets: next.length > 0 ? next : null, ...derived(next) });
  });
  const save = useEffectEvent((next: SetScore[]) => {
    setError(false);
    const end = beginWrite();
    writes.current += 1;
    void (async () => {
      try {
        const res = await fetch(`/api/events/${eventId}/live-score`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scoreSets: next.length > 0 ? next : null }),
        });
        if (!res.ok) throw new Error("live sets score");
      } catch {
        setError(true);
      } finally {
        writes.current -= 1;
        lastWrite.current = Date.now();
        end();
      }
    })();
  });

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    publish(sets);
    save(sets);
  }, [sets, publish, save]);

  return (
    <Box data-testid="live-sets-score" sx={{ mt: 2 }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{t("somethingWentWrong")}</Alert>}
      <TennisScoreBand
        teamOneName={teamOneName} teamTwoName={teamTwoName} scoreSets={sets}
        fallbackScoreOne={null} fallbackScoreTwo={null} fallbackScoreOneText={undefined} fallbackScoreTwoText={undefined}
        canEdit={canScore} onChange={setSets}
        setLabel={t("scoreSetLabel")} addSetLabel={t("addScoreSet")} tiebreakLabel={t("tiebreakLabel")}
      />
    </Box>
  );
}
