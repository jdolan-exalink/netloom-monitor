/**
 * Translator for code that runs outside a React component (formatters,
 * mappers, formatters of list rows). I18nProvider registers the active
 * translator while rendering, so everything below sees the current language.
 *
 * Before the provider mounts — and in unit tests — the identity translator is
 * in place, which simply returns the Spanish source string.
 */
export type Translate = (text: string, vars?: Record<string, string | number>) => string

/** Replaces {name} placeholders; unknown placeholders stay untouched. */
export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in vars ? String(vars[key]) : match))
}

// The identity translator still interpolates, so Spanish output is identical
// with or without a registered provider (unit tests, first render).
let translate: Translate = (text, vars) => interpolate(text, vars)

/** Registers the active translator; called by I18nProvider. */
export function registerTranslator(fn: Translate): void {
  translate = fn
}

/** Translates a Spanish source string outside React. */
export function tr(text: string, vars?: Record<string, string | number>): string {
  return translate(text, vars)
}
