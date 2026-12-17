import { useState } from "react";
import {
  Alert, Box, Button, Chip, Paper, Slider, Stack, TextField, Typography,
} from "@mui/material";
import CasinoIcon from "@mui/icons-material/Casino";
import BalanceIcon from "@mui/icons-material/Balance";
import { useT } from "~/lib/useT";
import {
  DEMO_PLAYER_COUNT,
  MAX_SKILL,
  MIN_SKILL,
  computeFairnessDemo,
  type FairnessProof,
} from "~/lib/fairnessDemo";

const SLOTS = Array.from({ length: DEMO_PLAYER_COUNT }, (_, i) => i);

/**
 * The pre-signup fairness proof. Ten editable names and skills, one tap, and
 * the exact mean random imbalance next to the app's own balanced draw.
 * Every edit clears the result so a visitor can never read a stale proof.
 */
export default function LandingFairnessDemo() {
  const t = useT();
  const [names, setNames] = useState<string[]>(() =>
    SLOTS.map((i) => t("fairnessDemoPlayer", { n: i + 1 })),
  );
  const [skills, setSkills] = useState<number[]>(() => SLOTS.map((i) => i + 1));
  const [proof, setProof] = useState<FairnessProof | null>(null);

  const trimmed = names.map((name) => name.trim());
  const duplicates = new Set(trimmed.map((name) => name.toLowerCase())).size !== trimmed.length;
  const invalid = trimmed.some((name) => name.length === 0) || duplicates;

  const editName = (i: number, value: string) => {
    setNames((prev) => prev.map((name, j) => (j === i ? value : name)));
    setProof(null);
  };
  const editSkill = (i: number, value: number) => {
    setSkills((prev) => prev.map((skill, j) => (j === i ? value : skill)));
    setProof(null);
  };
  const showProof = () => {
    setProof(computeFairnessDemo(trimmed.map((name, i) => ({ name, skill: skills[i] }))));
  };

  return (
    <Box component="section" sx={{ width: "100%", maxWidth: 840, mx: "auto", px: 2, py: { xs: 4, md: 6 } }}>
      <Stack spacing={0.5} sx={{ textAlign: "center", mb: 3 }}>
        <Typography variant="h5" component="h2" sx={{ fontWeight: 800 }}>
          {t("fairnessDemoTitle")}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t("fairnessDemoSubtitle")}
        </Typography>
      </Stack>

      <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, borderRadius: 2 }}>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
          {SLOTS.map((i) => (
            <Stack key={t("fairnessDemoPlayer", { n: i + 1 })} spacing={0.5}>
              <TextField
                size="small"
                label={t("fairnessDemoPlayer", { n: i + 1 })}
                value={names[i]}
                onChange={(event) => editName(i, event.target.value)}
                inputProps={{ "data-testid": `fairness-name-${i}` }}
              />
              <Stack direction="row" spacing={1.5} alignItems="center">
                <Slider
                  min={MIN_SKILL}
                  max={MAX_SKILL}
                  step={1}
                  value={skills[i]}
                  onChange={(_, value) => editSkill(i, value as number)}
                  aria-label={t("fairnessDemoSkill", { name: trimmed[i] || t("fairnessDemoPlayer", { n: i + 1 }) })}
                  valueLabelDisplay="auto"
                  data-testid={`fairness-skill-${i}`}
                />
                <Typography variant="caption" color="text.secondary" sx={{ minWidth: 28, textAlign: "right" }}>
                  {skills[i]}
                </Typography>
              </Stack>
            </Stack>
          ))}
        </Box>

        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 3, flexWrap: "wrap", gap: 1 }}>
          <Button
            variant="contained"
            onClick={showProof}
            disabled={invalid}
            startIcon={<CasinoIcon />}
            data-testid="fairness-cta"
          >
            {t("fairnessDemoCta")}
          </Button>
          {invalid && (
            <Alert severity="info" sx={{ py: 0, flex: 1 }} data-testid="fairness-invalid-hint">
              {t("fairnessDemoNeedNames")}
            </Alert>
          )}
        </Stack>

        {proof && (
          <Stack spacing={2} sx={{ mt: 3 }} data-testid="fairness-result">
            <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", gap: 1 }}>
              <Chip icon={<CasinoIcon />} label={t("fairnessDemoRandom", { n: proof.randomDelta })} data-testid="fairness-random" />
              <Chip icon={<BalanceIcon />} label={t("fairnessDemoBalanced", { n: proof.balancedDelta })} color="primary" data-testid="fairness-balanced" />
              <Chip label={t("fairnessDemoWin", { a: proof.winPercent[0], b: proof.winPercent[1] })} data-testid="fairness-win" />
            </Stack>
            <Stack direction="row" spacing={2} sx={{ flexWrap: "wrap", gap: 2 }}>
              {proof.teams.map((team, i) => (
                <Box key={t("fairnessDemoTeam", { n: i + 1 })} sx={{ flex: 1, minWidth: 200 }}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                    {t("fairnessDemoTeam", { n: i + 1 })}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {team.join(" · ")}
                  </Typography>
                </Box>
              ))}
            </Stack>
            <Typography variant="caption" color="text.secondary" data-testid="fairness-note">
              {t("fairnessDemoNote")}
            </Typography>
          </Stack>
        )}
      </Paper>
    </Box>
  );
}
