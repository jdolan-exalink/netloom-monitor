import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { EN } from './en'
import { interpolate, registerTranslator } from './registry'

export type Lang = 'es' | 'en'

const STORAGE_KEY = 'monitorloom.lang'

interface I18nValue {
  lang: Lang
  setLang: (lang: Lang) => void
  /**
   * Translate a Spanish source string. Spanish is the key: there is no
   * second dictionary to keep in sync, and a missing English entry simply
   * falls back to the original text instead of breaking the UI.
   */
  t: (text: string, vars?: Record<string, string | number>) => string
}

const I18nContext = createContext<I18nValue | null>(null)

function detectLang(): Lang {
  if (typeof window === 'undefined') return 'es'
  const stored = window.localStorage.getItem(STORAGE_KEY)
  return stored === 'en' ? 'en' : 'es'
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectLang)

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, lang)
    document.documentElement.lang = lang
  }, [lang])

  const setLang = useCallback((next: Lang) => setLangState(next), [])

  const t = useCallback(
    (text: string, vars?: Record<string, string | number>) => {
      const resolved = lang === 'es' ? text : (EN[text] ?? text)
      return interpolate(resolved, vars)
    },
    [lang],
  )

  // Formatters and mappers run outside React: they read the translator
  // registered here instead of receiving it as a parameter.
  useMemo(() => registerTranslator(t), [t])

  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext)
  if (!value) throw new Error('useI18n must be used inside I18nProvider')
  return value
}

export function useT(): I18nValue['t'] {
  return useI18n().t
}
