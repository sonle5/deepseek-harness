/** The Plugins page's two positions: the sidebar's Plugins panel and the Plugins section of Settings. */
import type { ReactNode } from 'react'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './slot-contract.ts'

/**
 * Render the Plugins page in the sidebar's Plugins panel.
 * @param props - the panel's Factory render share.
 * @returns the panel's `plugins.manager` occurrence.
 */
export function PluginsPanelOutlet({ renderFactorySlot }: PropsRenderFactories): ReactNode {
  return renderFactorySlot('plugins.manager', { position: 'panel' })
}

/**
 * Render the Plugins page in the Plugins section of Settings.
 * @param props - the Settings page's Factory render share.
 * @returns the Settings `plugins.manager` occurrence.
 */
export function PluginsSettingsOutlet({ renderFactorySlot }: PropsRenderFactories): ReactNode {
  return renderFactorySlot('plugins.manager', { position: 'settings' })
}

/**
 * The Plugins entry of the Settings section list. Settings shows the page through `settings.page`, so the
 * entry itself renders nothing wherever `settings.section.view` shows it.
 * @returns nothing.
 */
export function PluginsSettingsEntry(): ReactNode {
  return null
}
