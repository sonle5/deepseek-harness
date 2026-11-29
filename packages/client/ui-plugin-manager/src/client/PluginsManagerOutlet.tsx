/** The Plugins page's two positions: the sidebar's Plugins panel and the Plugins section of Settings. */
import type { ReactNode } from 'react'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from './slot-contract.ts'

/**
 * Render the shared Plugins page.
 * @param props - the position's Factory render share.
 * @returns the `plugins.manager` occurrence.
 */
export function PluginsManagerOutlet({ renderFactorySlot }: PropsRenderFactories): ReactNode {
  return renderFactorySlot('plugins.manager', {})
}

/**
 * The Plugins entry of the Settings section list. Settings shows the page through `settings.page`, so the
 * entry itself renders nothing wherever `settings.section.view` shows it.
 * @returns nothing.
 */
export function PluginsSettingsEntry(): ReactNode {
  return null
}
