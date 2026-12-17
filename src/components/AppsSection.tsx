import { Box, Button, Container, Stack, Typography, useTheme, useMediaQuery } from "@mui/material";
import AndroidIcon from "@mui/icons-material/Android";
import LocalCafeIcon from "@mui/icons-material/LocalCafe";
import { useT } from "~/lib/useT";
import { GITHUB_SPONSORS_URL, KO_FI_URL } from "~/components/SupportLinks";

const ANDROID_STORE_URL = "https://play.google.com/store/apps/details?id=com.cabeda.Convocados";
const DOCS_URL = "/docs/mobile";

/**
 * "Apps for every team" — landing-page cards: Android on Google Play and a
 * general "Support the project" card for hosting and Google Play costs. Native
 * iOS was retired (ADR 0054), so there is no iOS funding goal here. Create-a-game
 * remains the page's primary action; these cards are optional and outcome-driven.
 */
export default function AppsSection() {
  const t = useT();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));

  return (
    <Box sx={{ width: "100%", py: 4, px: 2 }}>
      <Container maxWidth="lg">
        <Typography
          variant="h4"
          component="h2"
          sx={{ textAlign: "center", mb: 3, fontWeight: 700, color: theme.palette.text.primary }}
        >
          {t("appsForEveryTeamTitle")}
        </Typography>

        <Stack
          direction={isMobile ? "column" : "row"}
          spacing={3}
          sx={{ justifyContent: "center", alignItems: "stretch" }}
        >
          {/* Android Play Store card */}
          <Box sx={{
            flex: 1,
            maxWidth: 520,
            width: "100%",
            mx: "auto",
            p: 3,
            border: 1,
            borderColor: "divider",
            borderRadius: 2,
            display: "flex",
            flexDirection: "column",
          }}>
            <Typography variant="h6" component="h3" fontWeight={700}>
              {t("betaBannerTitle")}
            </Typography>
            <Typography sx={{ mt: 1, mb: 2, flex: 1 }} color="text.secondary">
              {t("betaBannerBody")}
            </Typography>
            <Button
              component="a"
              href={ANDROID_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              variant="contained"
              startIcon={<AndroidIcon />}
              sx={{ alignSelf: "flex-start" }}
            >
              {t("landingBetaButton")}
            </Button>
          </Box>

          {/* General support card — no iOS funding goal (ADR 0054) */}
          <Box sx={{
            flex: 1,
            maxWidth: 520,
            width: "100%",
            mx: "auto",
            p: 3,
            border: 1,
            borderColor: "divider",
            borderRadius: 2,
            display: "flex",
            flexDirection: "column",
          }}>
            <Typography variant="h6" component="h3" fontWeight={700}>
              {t("supportProjectHeading")}
            </Typography>

            <Typography sx={{ mt: 1, mb: 2, flex: 1 }} color="text.secondary">
              {t("supportProjectBody")}
            </Typography>

            <Stack spacing={1} sx={{ mt: 2 }}>
              <Button
                component="a"
                href={KO_FI_URL}
                target="_blank"
                rel="noopener noreferrer"
                variant="contained"
                startIcon={<LocalCafeIcon />}
                sx={{ alignSelf: "flex-start" }}
              >
                {t("supportProjectCta")}
              </Button>
              <Typography
                variant="body2"
                component="a"
                href={GITHUB_SPONSORS_URL}
                target="_blank"
                rel="noopener noreferrer"
                sx={{ color: theme.palette.text.secondary, textDecoration: "underline" }}
              >
                {t("supportProjectMonthly")}
              </Typography>
              <Typography
                variant="body2"
                component="a"
                href={DOCS_URL}
                sx={{ color: theme.palette.text.secondary, textDecoration: "underline" }}
              >
                {t("appsLearnMore")}
              </Typography>
            </Stack>
          </Box>
        </Stack>
      </Container>
    </Box>
  );
}
