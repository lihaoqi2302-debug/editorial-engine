import type { EditorialMode, EditorialTheme } from "@editorial/semantic-schema";

export interface EditorialColorTokens {
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  rule: string;
  accent: string;
  accentTint: string;
}

export const editorialThemes: Record<EditorialTheme, EditorialColorTokens> = {
  paper: {
    bg: "#FAF8F5",
    surface: "#F3EFE6",
    ink: "#242321",
    muted: "#5C5852",
    rule: "#D5CEC2",
    accent: "#B85032",
    accentTint: "#F2DED6",
  },
  swiss: {
    bg: "#F8F9FA",
    surface: "#ECEFF3",
    ink: "#181A1F",
    muted: "#4E5663",
    rule: "#C9D0D8",
    accent: "#2B5B84",
    accentTint: "#DCE8F2",
  },
  dark: {
    bg: "#191817",
    surface: "#242220",
    ink: "#F2EEE7",
    muted: "#B8B0A4",
    rule: "#383430",
    accent: "#D47253",
    accentTint: "#3A2A24",
  },
};

export const editorialModes: Record<EditorialMode, { widthMm: number; heightMm: number }> = {
  a4: { widthMm: 210, heightMm: 297 },
  deck: { widthMm: 338.667, heightMm: 190.5 },
};

export function assertTheme(theme: string): asserts theme is EditorialTheme {
  if (!(theme in editorialThemes)) throw new Error(`Unknown editorial theme: ${theme}`);
}

export function assertMode(mode: string): asserts mode is EditorialMode {
  if (!(mode in editorialModes)) throw new Error(`Unknown editorial mode: ${mode}`);
}
