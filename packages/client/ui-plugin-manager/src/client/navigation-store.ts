/** Plugin page selection of each render position, shared by the page and cross-plugin navigation. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** Where a Plugins page occurrence renders: the sidebar's Plugins panel or the Plugins section of Settings. */
export type PluginsPosition = 'panel' | 'settings'

/**
 * The main or additional plugin list, or one bundle, official item, or bundle row of the Installed tab. A bundle or row
 * opened from a contributed tab names it in `returnTab`, and the bundle page's back returns to that tab's list.
 * `tabPage` is a page a contributed tab draws itself: `tab` is the tab that opened it and `page` the key that tab chose,
 * and the page shows only while that tab is selected.
 */
export type PluginsView =
  | { readonly kind: 'list' }
  | { readonly kind: 'more' }
  | { readonly kind: 'package'; readonly name: string; readonly from?: 'more'; readonly returnTab?: string }
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'row'; readonly name: string; readonly rowId: string; readonly from?: 'more'; readonly returnTab?: string }
  | { readonly kind: 'tabPage'; readonly tab: string; readonly page: string }

/** `installed` is the page's own tab; any other value is the id of a `plugins.tab` entry. */
type Navigation = { view: PluginsView; tab: string }
/**
 * Each position keeps its own selection, so navigating one never moves the other. `settingsShown` is true while the
 * Settings occurrence is mounted over the panel; that occurrence then owns the dialogs and notices both would show.
 */
type NavigationState = Record<PluginsPosition, Navigation> & { settingsShown: boolean }
type NavigationActions = {
  setView: (draft: NavigationState, position: PluginsPosition, view: PluginsView) => void
  setTab: (draft: NavigationState, position: PluginsPosition, tab: string) => void
  reset: (draft: NavigationState, position: PluginsPosition) => void
  enterSettings: (draft: NavigationState) => void
  leaveSettings: (draft: NavigationState) => void
}

const initial = (): Navigation => ({ view: { kind: 'list' }, tab: 'installed' })

/**
 * Create plugin page selection before the first page render.
 * @returns the registration-owned navigation store handle.
 */
export function createNavigationStore(): EngineStoreHandle<NavigationState, NavigationActions> {
  return defineStore({
    init: (): NavigationState => ({ panel: initial(), settings: initial(), settingsShown: false }),
    actions: {
      setView: (draft, position: PluginsPosition, view: PluginsView) => { draft[position].view = view },
      setTab: (draft, position: PluginsPosition, tab: string) => { draft[position].tab = tab },
      reset: (draft, position: PluginsPosition) => { draft[position] = initial() },
      enterSettings: (draft) => { draft.settingsShown = true },
      // Leaving the Plugins section starts its next visit at the list, as leaving the panel does.
      leaveSettings: (draft) => { draft.settingsShown = false; draft.settings = initial() },
    },
  })
}
