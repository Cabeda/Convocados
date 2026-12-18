import React, { createContext, use, useMemo, useState, useEffect, useLayoutEffect } from "react";
import { ThemeProvider, createTheme, type PaletteMode } from "@mui/material/styles";
import { CssBaseline } from "@mui/material";
import { buildThemeOptions } from "../theme";
import { applyDocumentThemeMode, initialThemeMode, persistThemeMode } from "../lib/themeMode";

type ThemeModeContextType = {
  mode: PaletteMode;
  toggleMode: () => void;
};

const ThemeModeContext = createContext<ThemeModeContextType>({
  mode: "light",
  toggleMode: () => {},
});

export const useThemeMode = () => use(ThemeModeContext);

export const ThemeModeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<PaletteMode>(initialThemeMode);

  // layout effect: the effective scheme flips in the same frame as the toggle.
  useLayoutEffect(() => {
    applyDocumentThemeMode(mode);
  }, [mode]);

  useEffect(() => {
    persistThemeMode(mode);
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
