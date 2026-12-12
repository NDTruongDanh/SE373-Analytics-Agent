import {
  ThemeProvider,
  useThemeModePreference,
  type ThemeMode,
  type ThemeModePreference,
} from "@openuidev/react-ui";
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { naoDarkTheme, naoLightTheme } from "@/theme/naoTheme";

export interface ThemeTransitionOrigin {
  x: number;
  y: number;
}

export interface AppThemeContextValue {
  mode: ThemeMode;
  preference: ThemeModePreference;
  setPreference: (next: ThemeModePreference) => void;
  toggleMode: (origin?: ThemeTransitionOrigin) => void;
}

const AppThemeContext = createContext<AppThemeContextValue | null>(null);

export function AppThemeProvider({ children }: { children: ReactNode }) {
  const { mode, preference, setPreference } = useThemeModePreference("se373-theme-mode");

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.classList.toggle("dark", mode === "dark");
  }, [mode]);

  const toggleMode = useCallback(
    (origin?: ThemeTransitionOrigin) => {
      const next: ThemeModePreference = mode === "dark" ? "light" : "dark";
      const startViewTransition =
        typeof document !== "undefined"
          ? (
              document as Document & {
                startViewTransition?: (cb: () => void) => { ready: Promise<void> };
              }
            ).startViewTransition
          : undefined;
      const prefersReducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      if (!startViewTransition || prefersReducedMotion) {
        setPreference(next);
        return;
      }

      const x = origin?.x ?? window.innerWidth / 2;
      const y = origin?.y ?? window.innerHeight / 2;
      const endRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
      );

      const transition = startViewTransition.call(document, () => {
        flushSync(() => {
          document.documentElement.classList.toggle("dark", next === "dark");
          setPreference(next);
        });
      });

      void transition.ready
        .then(() => {
          document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${x}px ${y}px)`,
                `circle(${endRadius}px at ${x}px ${y}px)`,
              ],
            },
            {
              duration: 550,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              pseudoElement: "::view-transition-new(root)",
            },
          );
        })
        .catch(() => {});
    },
    [mode, setPreference],
  );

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
