import React, { createContext, use, useMemo, useState, useEffect } from "react";
import { ThemeProvider, createTheme, type PaletteMode } from "@mui/material/styles";
import { CssBaseline } from "@mui/material";
import { buildThemeOptions } from "../theme";
import {
  applyThemeMode,
  prefersDarkTheme,
  readAppliedThemeMode,
  readStoredThemeMode,
  resolveThemeMode,
} from "../lib/themeMode";

type ThemeModeContextType = {
  mode: PaletteMode;
  toggleMode: () => void;
};

const ThemeModeContext = createContext<ThemeModeContextType>({
  mode: "light",
  toggleMode: () => {},
});

export const useThemeMode = () => use(ThemeModeContext);

function getInitialMode(): PaletteMode {
  if (typeof window === "undefined") return "light";
  // The inline script in BaseLayout already resolved and applied the answer
  // before first paint. Adopt it so MUI and the document cannot disagree.
  const applied = readAppliedThemeMode(document.documentElement);
  if (applied) return applied;
  return resolveThemeMode(
    readStoredThemeMode(window.localStorage),
    prefersDarkTheme(window.matchMedia ? window.matchMedia.bind(window) : undefined)
  );
}

export const ThemeModeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<PaletteMode>(getInitialMode);

  useEffect(() => {
    applyThemeMode(document.documentElement, mode);
    try {
      localStorage.setItem("themeMode", mode);
    } catch {
      // Private mode can block storage; the in-memory theme still works.
    }
  }, [mode]);

  const toggleMode = () => setMode((prev) => (prev === "light" ? "dark" : "light"));

  const theme = useMemo(
    () => createTheme(buildThemeOptions(mode)),
    [mode]
  );

  return (
    <ThemeModeContext value={{ mode, toggleMode }}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </ThemeModeContext>
  );
};
