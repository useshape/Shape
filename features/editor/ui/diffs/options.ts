/** Shared Diffs chrome. Changed lines only, on the same panel color as the rest of the app. */
export const HIDE_NATIVE_SCROLLBARS = `
:host, * { scrollbar-width: none; }
*::-webkit-scrollbar { width: 0; height: 0; display: none; }
`;

/** Pierre Dark paints the shadow host #0a0a0a. The panel is #181818. */
const PANEL_BG = `
:host {
  display: block;
  width: 100%;
  max-width: 100%;
  --diffs-bg: #181818;
  --diffs-dark-bg: #181818;
  --diffs-light-bg: #181818;
  background-color: #181818;
}
pre, code, [data-code] { background-color: #181818; }
`;

export const pierreDiffOptions = {
    theme: "pierre-dark",
    themeType: "dark",
    useTokenTransformer: true,
    diffStyle: "unified",
    diffIndicators: "none",
    disableLineNumbers: true,
    disableFileHeader: true,
    overflow: "scroll",
    tokenizeMaxLength: 20_000,
    parseDiffOptions: { context: 0 },
    unsafeCSS: `${HIDE_NATIVE_SCROLLBARS}
${PANEL_BG}
[data-separator] { display: none; }
`,
} as const;

export const pierreCodeOptions = {
    theme: "pierre-dark",
    themeType: "dark",
    useTokenTransformer: true,
    disableFileHeader: true,
    overflow: "scroll",
    tokenizeMaxLength: 20_000,
    unsafeCSS: `${HIDE_NATIVE_SCROLLBARS}
${PANEL_BG}`,
} as const;
