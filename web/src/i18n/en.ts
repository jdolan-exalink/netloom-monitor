import { EN_AGENTS } from './en/agents'
import { EN_DASHBOARD } from './en/dashboard'
import { EN_DEVICES } from './en/devices'
import { EN_LINKS } from './en/links'
import { EN_MAPS } from './en/maps'
import { EN_SECURITY } from './en/security'
import { EN_SETTINGS } from './en/settings'
import { EN_NODES } from './en/nodes'
import { EN_SETUP } from './en/setup'
import { EN_SHELL } from './en/shell'
import { EN_VPNS } from './en/vpns'

/**
 * Every English translation, keyed by the Spanish source string. Modules own
 * their own file so they can be translated independently; an unknown key
 * falls back to the Spanish text at runtime (see useT).
 */
export const EN: Record<string, string> = {
  ...EN_AGENTS,
  ...EN_SHELL,
  ...EN_SETTINGS,
  ...EN_DASHBOARD,
  ...EN_DEVICES,
  ...EN_MAPS,
  ...EN_NODES,
  ...EN_LINKS,
  ...EN_SECURITY,
  ...EN_SETUP,
  ...EN_VPNS,
}
