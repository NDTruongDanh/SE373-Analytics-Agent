import { createTheme, defaultLightTheme } from "@openuidev/react-ui";

export const NAO_CHART_PALETTE_LIGHT = [
  "oklch(0.47 0.13 255)",
  "oklch(0.57 0.17 338)",
  "oklch(0.56 0.14 151)",
  "oklch(0.56 0.20 300)",
  "oklch(0.58 0.19 20)",
  "oklch(0.62 0.16 57)",
  "oklch(0.56 0.17 240)",
  "oklch(0.57 0.11 188)",
  "oklch(0.61 0.16 323)",
  "oklch(0.63 0.13 113)",
  "oklch(0.53 0.19 268)",
  "oklch(0.52 0.13 15)",
];

export const NAO_CHART_PALETTE_DARK = [
  "oklch(0.65 0.14 255)",
  "oklch(0.76 0.17 338)",
  "oklch(0.76 0.15 151)",
  "oklch(0.73 0.17 300)",
  "oklch(0.72 0.17 20)",
  "oklch(0.81 0.16 57)",
  "oklch(0.72 0.15 240)",
  "oklch(0.79 0.13 188)",
  "oklch(0.76 0.15 323)",
  "oklch(0.83 0.16 113)",
  "oklch(0.69 0.16 268)",
  "oklch(0.69 0.12 15)",
];

const fontShorthands = Object.fromEntries(
  Object.entries(defaultLightTheme).flatMap(([key, value]) => {
    const shorthand = typeof value === "string" && /^(\d+) (\d+)px\/([\d.]+) /.exec(value);
    if (!key.startsWith("text") || !shorthand) return [];

    const [, weight, size, lineHeight] = shorthand;
    const pixels = Number(size);
    const fontSize = pixels < 12 ? 12 : pixels === 13 ? 14 : pixels;
    const font = key.startsWith("textCode") ? "var(--font-mono)" : "var(--font-sans)";
    return [[key, `${weight === defaultLightTheme.fontWeightMedium ? "500" : weight} ${fontSize / 16}rem/${lineHeight} ${font}`]];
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
  space3xs: "var(--spacing)",
  space2xs: "var(--spacing)",
  spaceXs: "calc(var(--spacing) * 2)",
  spaceS: "calc(var(--spacing) * 2)",
  spaceSM: "calc(var(--spacing) * 3)",
  spaceM: "calc(var(--spacing) * 4)",
  spaceL: "calc(var(--spacing) * 4)",
  spaceXl: "calc(var(--spacing) * 6)",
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
  textNeutralTertiary: "var(--muted-foreground)",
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
  textNeutralTertiary: "var(--muted-foreground)",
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
