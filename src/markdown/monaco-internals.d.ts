/**
 * Types for three corners of Monaco that have no declarations but that
 * `editorThemes.ts` has to read: the theme service (which knows how a theme
 * resolves), and the colour registry that lists every colour id a theme can
 * define.
 *
 * They are read here rather than from anywhere public because standalone Monaco
 * has no public way to say "what does this theme resolve `editorWidget.foreground`
 * to" — and that is exactly the question per-editor theming has to answer. The
 * shapes are the minimum this app uses; `editorThemes.ts` says why it reads them
 * at all and what happens when they are not there.
 *
 * Declared as `unknown` where Monaco's own generic parameters would have to be
 * restated: the values are handed straight back to Monaco, and a restated
 * signature that drifts from the real one would be worse than none.
 */
declare module "monaco-editor/editor/standalone/browser/standaloneServices.js" {
  export const StandaloneServices: {
    get<T>(id: unknown): T;
  };
}

declare module "monaco-editor/editor/standalone/common/standaloneTheme.js" {
  export const IStandaloneThemeService: unknown;
}

declare module "monaco-editor/platform/registry/common/platform.js" {
  export const Registry: {
    as<T>(id: unknown): T;
  };
}

declare module "monaco-editor/platform/theme/common/colorUtils.js" {
  export const Extensions: { ColorContribution: unknown };
}
