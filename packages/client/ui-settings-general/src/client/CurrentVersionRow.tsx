/** Installed release version in General Settings for Web and Desktop. */
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { DesktopBuild } from '../types.ts'
import css from './CurrentVersionRow.module.css'

/** Packaged Desktop build supplied by the settings owner; Web and development launches supply none. */
export interface CurrentVersionRowInjected {
  build: DesktopBuild | undefined
}

/**
 * Render the version embedded by the client build; partial builds without metadata omit the row.
 * @param props - runtime share, packaged build and localized copy.
 * @returns the current release label with its build number and commit when packaged, or nothing when build metadata is absent.
 */
export function CurrentVersionRow({ build, t }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<CurrentVersionRowInjected>) {
  const version = process.env.DSH_CLIENT_VERSION
  if (version === undefined) return null
  return <div className={css.row}>{build === undefined
    ? t('general.currentVersion', { version })
    : t('general.currentVersionBuild', { version, build: build.number, commit: build.commit })}</div>
}
