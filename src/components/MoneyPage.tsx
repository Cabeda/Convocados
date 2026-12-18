/* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- Sync-from-server pattern: server data initializes local state, async fetch responses set state. Common in this codebase. */
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Box, Button, Chip, CircularProgress, Container, Divider, Paper, Stack, Typography,
} from "@mui/material";
import PaymentsIcon from "@mui/icons-material/Payments";
import { ThemeModeProvider } from "./ThemeModeProvider";
import { ResponsiveLayout } from "./ResponsiveLayout";
import { PayVia } from "./event/story/PayVia";
import { useLocale } from "~/lib/useT";
import { useSession } from "~/lib/auth.client";
import { useFeatureFlagsState } from "~/lib/useFeatureFlags";
import { apiRequest } from "~/lib/api/client";
import { formatMoneyCompact } from "~/lib/money";
import { formatDateInTz } from "~/lib/timezones";
import type { PaymentMethod } from "~/lib/paymentMethods";

interface MoneyCharge {
  id: string;
  kind: "owe" | "owed";
  name: string;
  amount: number;
  currency: string;
  eventId: string;
  eventTitle: string;
  eventTimezone: string;
  gameId: string;
  eventPlayerId: string;
  status: "pending" | "sent";
  dateTime: string;
  methods: PaymentMethod[];
}

export default function MoneyPage() {
  const { locale, t } = useLocale();
  const { data: session, isPending: sessionLoading } = useSession();
  const { flags, loaded: flagsLoaded } = useFeatureFlagsState();
  const journeyOn = flags.multiGroupJourney;
  const [charges, setCharges] = useState<MoneyCharge[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const data = (await apiRequest("GET /api/me/money")) as { charges?: MoneyCharge[] };
    setCharges(data.charges ?? []);
  }, []);

  useEffect(() => {
    if (!session?.user || !flagsLoaded || !journeyOn) return;
    setLoading(true);
    load()
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [session?.user, flagsLoaded, journeyOn, load]);

  const act = async (charge: MoneyCharge) => {
    setBusyId(charge.id);
    setError(false);
    try {
      if (charge.kind === "owe") {
        await apiRequest("POST /api/events/{id}/payments/settlement/self-report", {
          params: { id: charge.eventId },
          body: { gameId: charge.gameId, eventPlayerId: charge.eventPlayerId },
        });
      } else {
        await apiRequest("PUT /api/events/{id}/payments/settlement", {
          params: { id: charge.eventId },
          body: { gameId: charge.gameId, eventPlayerId: charge.eventPlayerId },
        });
      }
      await load();
    } catch {
      setError(true);
    } finally {
      setBusyId(null);
    }
  };

  if (sessionLoading || (session?.user && !flagsLoaded)) {
    return (
      <ThemeModeProvider><ResponsiveLayout>
        <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}><CircularProgress /></Box>
      </ResponsiveLayout></ThemeModeProvider>
    );
  }

  if (!session?.user) {
    return (
      <ThemeModeProvider><ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 8, textAlign: "center" }}>
          <Typography variant="h5" fontWeight={700} gutterBottom>{t("signIn")}</Typography>
          <Button variant="contained" href="/auth/signin">{t("signIn")}</Button>
        </Container>
      </ResponsiveLayout></ThemeModeProvider>
    );
  }

  if (!journeyOn) {
    return (
      <ThemeModeProvider><ResponsiveLayout>
        <Container maxWidth="sm" sx={{ py: 8 }}>
          <Alert severity="info">{t("journeyNotEnabled")}</Alert>
        </Container>
      </ResponsiveLayout></ThemeModeProvider>
    );
  }

  const totals = new Map<string, { owe: number; owed: number }>();
  for (const charge of charges ?? []) {
    const entry = totals.get(charge.currency) ?? { owe: 0, owed: 0 };
    if (charge.kind === "owe") entry.owe += charge.amount;
    else entry.owed += charge.amount;
    totals.set(charge.currency, entry);
  }
  const chargesList = charges ?? [];

  return (
    <ThemeModeProvider>
      <ResponsiveLayout>
        <Container maxWidth="md" sx={{ py: 4 }}>
          <Stack spacing={3}>
            <Box>
              <Typography component="h1" variant="h4" fontWeight={700}>{t("settleUpTitle")}</Typography>
              <Typography variant="body2" color="text.secondary">{t("moneyAcrossGroups")}</Typography>
            </Box>

            {error && <Alert severity="error">{t("somethingWentWrong")}</Alert>}

            {loading ? (
              <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress /></Box>
            ) : chargesList.length === 0 ? (
              <Paper variant="outlined" sx={{ p: 3, borderRadius: 2, textAlign: "center" }}>
                <Typography variant="body1">{t("paymentsNoUnsettled")}</Typography>
              </Paper>
            ) : (
              <>
                <Paper variant="outlined" sx={{ p: 2.5, borderRadius: 2 }}>
                  <Stack spacing={1.5}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <PaymentsIcon color="action" />
                      <Typography variant="subtitle1" fontWeight={600}>{t("moneyAcrossGroups")}</Typography>
                    </Stack>
                    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
                      {[...totals.entries()].map(([currency, entry]) => (
                        <Box key={currency} sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                          {entry.owe > 0 && (
                            <Chip
                              color="error"
                              variant="outlined"
                              label={`${t("paymentsToPay")} ${formatMoneyCompact(entry.owe, currency, locale)}`}
                            />
                          )}
                          {entry.owed > 0 && (
                            <Chip
                              color="success"
                              variant="outlined"
                              label={`${t("paymentsToReceive")} ${formatMoneyCompact(entry.owed, currency, locale)}`}
                            />
                          )}
                        </Box>
                      ))}
                    </Stack>
                  </Stack>
                </Paper>

                <Stack spacing={1.5} divider={<Divider flexItem />}>
                  {chargesList.map((charge) => {
                    const amount = formatMoneyCompact(charge.amount, charge.currency, locale);
                    const dateLabel = formatDateInTz(new Date(charge.dateTime), locale, charge.eventTimezone || "UTC", {
                      weekday: "short", day: "numeric", month: "short",
                    });
                    return (
                      <Paper
                        key={charge.id}
                        data-testid={`money-charge-${charge.id}`}
                        variant="outlined"
                        sx={{
                          p: 2,
                          borderRadius: 2,
                          borderLeft: "4px solid",
                          borderLeftColor: charge.kind === "owe" ? "error.main" : "primary.main",
                        }}
                      >
                        <Stack spacing={1.25}>
                          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1.5, flexWrap: "wrap" }}>
                            <Box>
                              <Typography variant="subtitle1" fontWeight={600}>
                                {charge.kind === "owe"
                                  ? t("moneyYouOwePerson", { name: charge.name, amount })
                                  : t("moneyOwedBy", { name: charge.name, amount })}
                              </Typography>
                              <Typography variant="body2" color="text.secondary">
                                {charge.eventTitle} · {dateLabel}
                              </Typography>
                            </Box>
                            <Chip
                              size="small"
                              variant="outlined"
                              color={charge.kind === "owe" ? "warning" : "success"}
                              label={charge.kind === "owe" ? t("paymentsToPay") : t("paymentsToReceive")}
                            />
                          </Box>
                          {charge.kind === "owe" && charge.status === "sent" && (
                            <Typography variant="body2" color="text.secondary">
                              {t("recapPayReported", { amount, payer: charge.name })}
                            </Typography>
                          )}
                          {charge.kind === "owe" && charge.methods.length > 0 && (
                            <PayVia methods={charge.methods} amount={charge.amount} currency={charge.currency} inset={false} />
                          )}
                          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
                            {(charge.kind === "owed" || charge.status === "pending") && (
                              <Button
                                size="small"
                                variant="contained"
                                disabled={busyId === charge.id}
                                onClick={() => void act(charge)}
                                sx={{ minHeight: 44 }}
                              >
                                {t("paymentsMarkPaid")}
                              </Button>
                            )}
                            <Button size="small" variant="outlined" href={`/events/${charge.eventId}/payments`} sx={{ minHeight: 44 }}>
                              {t("openGame")}
                            </Button>
                          </Stack>
                        </Stack>
                      </Paper>
                    );
                  })}
                </Stack>
              </>
            )}
          </Stack>
        </Container>
      </ResponsiveLayout>
    </ThemeModeProvider>
  );
}
