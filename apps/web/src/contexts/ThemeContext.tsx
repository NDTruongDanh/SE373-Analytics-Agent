import {
  ThemeProvider,
  useThemeModePreference,
  type ThemeMode,
  type ThemeModePreference,
} from "@openuidev/react-ui";
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { naoDarkTheme, naoLightTheme } from "@/theme/naoTheme";

export interface AppThemeContextValue {
  mode: ThemeMode;
  preference: ThemeModePreference;
  setPreference: (next: ThemeModePreference) => void;
  toggleMode: () => void;
}

const AppThemeContext = createContext<AppThemeContextValue | null>(null);

export function AppThemeProvider({ children }: { children: ReactNode }) {
  const { mode, preference, setPreference } = useThemeModePreference("se373-theme-mode");

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.classList.toggle("dark", mode === "dark");
  }, [mode]);

  const toggleMode = useCallback(() => {
    setPreference(mode === "dark" ? "light" : "dark");
  }, [mode, setPreference]);

  const value = useMemo<AppThemeContextValue>(
    () => ({ mode, preference, setPreference, toggleMode }),
    [mode, preference, setPreference, toggleMode],
  );

  return (
    <AppThemeContext.Provider value={value}>
      <ThemeProvider
        mode={mode}
        lightTheme={naoLightTheme}
        darkTheme={naoDarkTheme}
        cssSelector="body"
      >
        {children}
      </ThemeProvider>
    </AppThemeContext.Provider>
  );
}

export function useAppTheme(): AppThemeContextValue {
  const ctx = useContext(AppThemeContext);
  if (!ctx) {
    return {
      mode: "light",
      preference: "system",
      setPreference: () => {},
      toggleMode: () => {},
    };
  }
  return ctx;
}
