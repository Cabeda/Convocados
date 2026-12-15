import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Alert, Box, Button, IconButton, TextField } from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import { useT } from "~/lib/useT";
import type { SetScore } from "~/lib/scoring";
import { TennisScoreBand } from "../../HistoryCardFull";
import { Scoreboard } from "./Scoreboard";
export type LiveScoreValue = { scoreOne: number | null; scoreTwo: number | null };
type Side = "one" | "two";
/** The live Game's score: tap a side for +1, or open a correction to type it. Online only, and it says when it fails. */
export function LiveScore({ eventId, teamOneName, teamTwoName, scoreOne, scoreTwo, canScore, onChange, beginWrite }: {
  eventId: string; teamOneName: string; teamTwoName: string; scoreOne: number | null; scoreTwo: number | null;
  /** Owner/admin/player may score; everyone else reads. The write is tracked so a poll cannot put the old score back. */
  canScore: boolean; onChange: (score: LiveScoreValue) => void; beginWrite: () => () => void;
}) {
  const t = useT();
  const [correcting, setCorrecting] = useState<Side | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);
  const send = async (side: Side, body: { delta: number } | { score: number }) => {
    setError(false);
    const end = beginWrite();
    try {
      const res = await fetch(`/api/events/${eventId}/live-score`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ side, ...body }) });
      if (!res.ok) throw new Error("live score");
      onChange((await res.json()) as LiveScoreValue);
      return true;
    } catch { setError(true); return false; } finally { end(); }
  };
  const save = () => {
    const score = value.trim() === "" ? NaN : Number(value);
    if (!Number.isInteger(score) || score < 0) return setError(true);
    void send(correcting!, { score }).then((ok) => { if (ok) setCorrecting(null); });
  };
  const name = correcting === "one" ? teamOneName : teamTwoName;
  const side = (side: Side, label: string, score: number | null) => (
    <Box key={side}>
      <IconButton aria-label={`${label} +1`} onClick={() => void send(side, { delta: 1 })}><AddIcon /></IconButton>
      <IconButton aria-label={`${t("score")} ${label}`} onClick={() => { setCorrecting(side); setValue(String(score ?? 0)); }}><MoreVertIcon /></IconButton>
    </Box>
  );
  return (
    <Box data-testid="live-score" sx={{ mt: 2 }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{t("somethingWentWrong")}</Alert>}
      <Scoreboard teamOneName={teamOneName} teamTwoName={teamTwoName} scoreOne={scoreOne ?? 0} scoreTwo={scoreTwo ?? 0} compact={false} />
      {canScore && <Box sx={{ display: "flex", justifyContent: "center", gap: 2 }}>{side("one", teamOneName, scoreOne)}{side("two", teamTwoName, scoreTwo)}</Box>}
      {correcting && (
        <Box sx={{ mt: 1, display: "flex", gap: 1, alignItems: "center", justifyContent: "center" }}>
          <TextField autoFocus size="small" type="number" label={`${name} ${t("score")}`} value={value} onChange={(event) => setValue(event.target.value)} sx={{ width: 128 }} />
          <Button size="small" variant="contained" onClick={save}>{t("saveScore")}</Button>
          <Button size="small" onClick={() => setCorrecting(null)}>{t("cancel")}</Button>
        </Box>
      )}
    </Box>
  );
}

export type LiveSetsValue = { scoreOne: number | null; scoreTwo: number | null; scoreSets: SetScore[] | null };

/** The live Game's sets (tennis/padel): +/- a game or a tiebreak point per set, saved on every tap.
 *  The difference from the scalar board is only this: a set's games live in a list, so each tap
 *  sends the whole next list — computed from the latest list we hold, so two taps in flight
 *  still add up — and the server answers with the list it stored. */
export function LiveSetsScore({ eventId, teamOneName, teamTwoName, scoreSets, canScore, onChange, beginWrite }: {
  eventId: string; teamOneName: string; teamTwoName: string; scoreSets: SetScore[];
  canScore: boolean; onChange: (value: LiveSetsValue) => void; beginWrite: () => () => void;
}) {
  const t = useT();
  const [error, setError] = useState(false);
  const latest = useRef(scoreSets);
  useEffect(() => { latest.current = scoreSets; }, [scoreSets]);
  const sendSets = async (next: SetScore[]) => {
    setError(false);
    latest.current = next;
    const end = beginWrite();
    try {
      const res = await fetch(`/api/events/${eventId}/live-score`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scoreSets: next }) });
      if (!res.ok) throw new Error("live score");
      const body = (await res.json()) as LiveSetsValue;
      // A newer tap is already in flight on top of this list: its answer wins, this one is stale.
      if (latest.current === next) { latest.current = body.scoreSets ?? next; onChange(body); }
    } catch {
      setError(true);
      if (latest.current === next) latest.current = scoreSets;
    } finally { end(); }
  };
  const onBandChange: Dispatch<SetStateAction<SetScore[]>> = (updater) => {
    const next = typeof updater === "function" ? (updater as (current: SetScore[]) => SetScore[])(latest.current) : updater;
    void sendSets(next);
  };
  return (
    <Box data-testid="live-score" sx={{ mt: 2 }}>
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{t("somethingWentWrong")}</Alert>}
      <TennisScoreBand
        teamOneName={teamOneName}
        teamTwoName={teamTwoName}
        scoreSets={scoreSets}
        fallbackScoreOne={0}
        fallbackScoreTwo={0}
        canEdit={canScore}
        onChange={onBandChange}
        setLabel={t("scoreSetLabel")}
        addSetLabel={t("addScoreSet")}
        tiebreakLabel={t("tiebreakLabel")}
      />
    </Box>
  );
}
