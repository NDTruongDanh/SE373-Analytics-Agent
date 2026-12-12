import { createTheme, defaultLightTheme } from "@openuidev/react-ui";

export const NAO_CHART_PALETTE_LIGHT = [
  "oklch(0.56 0.17 240)",
  "oklch(0.67 0.18 45)",
  "oklch(0.62 0.14 195)",
  "oklch(0.65 0.17 80)",
  "oklch(0.5077 0.281 277.89)",
  "oklch(0.63 0.2 20)",
  "oklch(0.54 0.22 295)",
  "oklch(0.52 0.2 260)",
  "oklch(0.6 0.16 155)",
  "oklch(0.61 0.2 350)",
  "oklch(0.62 0.14 220)",
  "oklch(0.63 0.17 125)",
];

export const NAO_CHART_PALETTE_DARK = [
  "oklch(0.72 0.15 240)",
  "oklch(0.76 0.16 50)",
  "oklch(0.74 0.13 195)",
  "oklch(0.8 0.15 85)",
  "oklch(0.721 0.157 290.2)",
  "oklch(0.72 0.18 22)",
  "oklch(0.7 0.18 300)",
  "oklch(0.68 0.18 260)",
  "oklch(0.72 0.15 155)",
  "oklch(0.72 0.17 350)",
  "oklch(0.76 0.12 220)",
  "oklch(0.78 0.15 125)",
];

const fontShorthands = Object.fromEntries(
  Object.entries(defaultLightTheme).flatMap(([key, value]) => {
    const shorthand = typeof value === "string" && /^(\d+) (\d+px\/[\d.]+) /.exec(value);
    if (!key.startsWith("text") || !shorthand) return [];

    const [, weight, size] = shorthand;
    const font = key.startsWith("textCode") ? "var(--font-mono)" : "var(--font-sans)";
    return [[key, `${weight === defaultLightTheme.fontWeightMedium ? "500" : weight} ${size} ${font}`]];
  }),
);

const sharedTheme = {
  ...fontShorthands,
  fontBody: "var(--font-sans)",
  fontHeading: "var(--font-sans)",
  fontLabel: "var(--font-sans)",
  fontNumbers: "var(--font-sans)",
  fontCode: "var(--font-mono)",
  fontWeightMedium: "500",
  fontVariationRegular: "normal",
  fontVariationMedium: "normal",
  radiusS: "6px",
  radiusM: "10px",
  radiusL: "14px",
  radiusXl: "18px",
  radius2xl: "22px",
  textBrand: "var(--primary)",
  textAccentPrimary: "var(--primary-foreground)",
  interactiveAccentDefault: "var(--primary)",
  interactiveAccentHover: "var(--primary-hover)",
  interactiveAccentPressed: "var(--primary-active)",
  interactiveAccentDisabled: "var(--muted)",
  highlight: "var(--accent)",
  borderAccent: "color-mix(in oklab, var(--ring) 45%, transparent)",
  borderAccentEmphasis: "var(--ring)",
  borderAccentSelected: "var(--ring)",
  infoBackground: "var(--info-surface)",
  successBackground: "var(--success-surface)",
  alertBackground: "var(--warning-surface)",
  dangerBackground: "var(--destructive-surface)",
  textInfoPrimary: "var(--info)",
  textSuccessPrimary: "var(--success)",
  textAlertPrimary: "var(--warning)",
  textDangerPrimary: "var(--destructive)",
  chatUserResponseBg: "var(--muted)",
  chatUserResponseText: "var(--foreground)",
};

export const naoLightTheme = createTheme({
  ...sharedTheme,
  background: "oklch(1 0 0)",
  foreground: "oklch(0.985 0 0)",
  popoverBackground: "oklch(1 0 0)",
  sunkLight: "oklch(0.975 0.002 270)",
  sunk: "oklch(0.955 0.003 270)",
  sunkDeep: "oklch(0.93 0.005 270)",
  elevatedLight: "oklch(1 0 0)",
  elevated: "oklch(1 0 0)",
  elevatedStrong: "oklch(0.99 0.002 270)",
  textNeutralPrimary: "oklch(0.18 0.006 270)",
  textNeutralSecondary: "oklch(0.45 0.008 270)",
  textNeutralTertiary: "oklch(0.6 0.008 270)",
  borderDefault: "oklch(0 0 0 / 0.1)",
  borderInteractive: "oklch(0 0 0 / 0.14)",
  borderInteractiveEmphasis: "oklch(0 0 0 / 0.24)",
  defaultChartPalette: NAO_CHART_PALETTE_LIGHT,
  barChartPalette: NAO_CHART_PALETTE_LIGHT,
  lineChartPalette: NAO_CHART_PALETTE_LIGHT,
  areaChartPalette: NAO_CHART_PALETTE_LIGHT,
  pieChartPalette: NAO_CHART_PALETTE_LIGHT,
  radarChartPalette: NAO_CHART_PALETTE_LIGHT,
  radialChartPalette: NAO_CHART_PALETTE_LIGHT,
  horizontalBarChartPalette: NAO_CHART_PALETTE_LIGHT,
});

export const naoDarkTheme = createTheme({
  ...sharedTheme,
  background: "oklch(0.145 0.005 270)",
  foreground: "oklch(0.205 0.008 270)",
  popoverBackground: "oklch(0.21 0.008 270)",
  sunkLight: "oklch(0.175 0.006 270)",
  sunk: "oklch(0.24 0.009 270)",
  sunkDeep: "oklch(0.28 0.011 270)",
  elevatedLight: "oklch(0.22 0.008 270)",
  elevated: "oklch(0.24 0.009 270)",
  elevatedStrong: "oklch(0.28 0.011 270)",
  textNeutralPrimary: "oklch(0.96 0.004 260)",
  textNeutralSecondary: "oklch(0.7 0.012 270)",
  textNeutralTertiary: "oklch(0.56 0.012 270)",
  borderDefault: "oklch(1 0 0 / 0.1)",
  borderInteractive: "oklch(1 0 0 / 0.16)",
  borderInteractiveEmphasis: "oklch(1 0 0 / 0.28)",
  defaultChartPalette: NAO_CHART_PALETTE_DARK,
  barChartPalette: NAO_CHART_PALETTE_DARK,
  lineChartPalette: NAO_CHART_PALETTE_DARK,
  areaChartPalette: NAO_CHART_PALETTE_DARK,
  pieChartPalette: NAO_CHART_PALETTE_DARK,
  radarChartPalette: NAO_CHART_PALETTE_DARK,
  radialChartPalette: NAO_CHART_PALETTE_DARK,
  horizontalBarChartPalette: NAO_CHART_PALETTE_DARK,
});
