import { useState } from "react";
import { Box, Button, Paper, Slider, Stack, TextField, Typography } from "@mui/material";
import {
  DEMO_MAX_SKILL,
  DEMO_MIN_SKILL,
  fairnessDemo,
  validateDemoPlayers,
  type DemoPlayerInput,
  type FairnessDemoResult,
} from "~/lib/fairnessDemo";
import { useT } from "~/lib/useT";

/** One editable demo row; the id keeps React keys stable while names change. */
interface DemoRow extends DemoPlayerInput {
  id: number;
}

const DEFAULT_NAMES = ["Ana", "Ben", "Cleo", "Dan", "Eve", "Finn", "Gia", "Hugo", "Ivy", "Jay"];
const DEFAULT_SKILLS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
const DEFAULT_ROWS: DemoRow[] = DEFAULT_NAMES.map((name, i) => ({ id: i, name, skill: DEFAULT_SKILLS[i] }));

/**
 * The pre-signup fairness proof (#2380): ten editable players, one tap, and
 * the random-vs-balanced Δ the app's own balancer produces. Any edit clears
 * the result, so a shown proof can never describe different players than the
 * ones on screen.
 */
export default function LandingFairnessDemo() {
  const t = useT();
  const [rows, setRows] = useState<DemoRow[]>(DEFAULT_ROWS);
  const [result, setResult] = useState<FairnessDemoResult | null>(null);
  const validation = validateDemoPlayers(rows);

  const updateRow = (id: number, patch: Partial<DemoPlayerInput>) => {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    setResult(null);
  };

  const handleTap = () => {
    if (!validation.ok) return;
    setResult(fairnessDemo(validation.players, [t("tbTeam1"), t("tbTeam2")]));
  };

  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: 2, width: "100%" }}>
      <Typography variant="h6" fontWeight={700} gutterBottom>
        {t("landingDemoTitle")}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {t("landingDemoIntro")}
      </Typography>

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
        {rows.map((row, index) => (
          <Box key={row.id}>
            <TextField
              size="small"
              fullWidth
              value={row.name}
              onChange={(event) => updateRow(row.id, { name: event.target.value })}
              inputProps={{ "aria-label": t("landingDemoNameLabel", { n: String(index + 1) }) }}
            />
            <Typography variant="caption" color="text.secondary">
              {t("landingDemoSkill", { skill: String(row.skill) })}
            </Typography>
            <Slider
              value={row.skill}
              min={DEMO_MIN_SKILL}
              max={DEMO_MAX_SKILL}
              step={1}
              size="small"
              onChange={(_, value) =>
                updateRow(row.id, { skill: Array.isArray(value) ? value[0] : value })
              }
              aria-label={t("landingDemoSkillLabel", { name: row.name.trim() || String(index + 1) })}
            />
          </Box>
        ))}
      </Box>

      {!validation.ok && (
        <Typography data-testid="fairness-demo-hint" variant="caption" color="warning.main" sx={{ display: "block", mt: 1.5 }}>
          {t("landingDemoNeedNames")}
        </Typography>
      )}

      <Button variant="contained" disabled={!validation.ok} onClick={handleTap} sx={{ mt: 2 }}>
        {t("landingDemoTap")}
      </Button>

      {result && (
        <Stack spacing={0.75} data-testid="fairness-demo-result" sx={{ mt: 2, pt: 2, borderTop: "1px dashed", borderColor: "divider" }}>
          <Typography data-testid="fairness-demo-random-delta" variant="body2">
            {t("landingDemoRandomDelta", { delta: result.randomDelta.toFixed(1) })}
          </Typography>
          <Typography data-testid="fairness-demo-balanced-delta" variant="body2">
            {t("landingDemoBalancedDelta", { delta: result.balancedDelta.toFixed(1) })}
          </Typography>
          <Typography data-testid="fairness-demo-win-chance" variant="body2" fontWeight={700}>
            {`${t("tbTeam1")} ${result.balancedPercent[0]}% · ${result.balancedPercent[1]}% ${t("tbTeam2")}${result.balanced ? ` · ${t("tbBalanced")}` : ""}`}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {`${t("tbTeam1")}: ${result.teams[0].join(", ")}`}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {`${t("tbTeam2")}: ${result.teams[1].join(", ")}`}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {t("landingDemoDeltaNote")}
          </Typography>
        </Stack>
      )}
    </Paper>
  );
}
