import { Box, Button, Container, Stack, Typography, useTheme, useMediaQuery } from "@mui/material";
import AndroidIcon from "@mui/icons-material/Android";
import LocalCafeIcon from "@mui/icons-material/LocalCafe";
import { useT } from "~/lib/useT";
import { GITHUB_SPONSORS_URL, KO_FI_URL } from "./SupportLinks";

const ANDROID_STORE_URL = "https://play.google.com/store/apps/details?id=com.cabeda.Convocados";
const DOCS_URL = "/docs/mobile";

/**
 * "Apps for every team" — landing-page cards for the native mobile apps.
 * Android is available on Google Play; iOS is served by the installable web
 * app (ADR 0054, see /docs/mobile). The second card carries the general
 * support links. Create-a-game remains the page's primary action; these
 * cards are optional and outcome-driven.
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

          {/* General support card */}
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

            <Typography sx={{ mt: 2, flex: 1 }} color="text.secondary">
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
