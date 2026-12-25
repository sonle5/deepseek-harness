/** Plugin page selection of each render position, shared by the page and cross-plugin navigation. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** Where a Plugins page occurrence renders: the sidebar's Plugins panel or the Plugins section of Settings. */
export type PluginsPosition = 'panel' | 'settings'

/**
 * The main plugin workspace selection, or one bundle, official item, or bundle row of the Installed tab. A bundle or row
 * opened from a contributed tab names it in `returnTab`, and the bundle page's back returns to that tab's list.
 * `tabPage` is a page a contributed tab draws itself: `tab` is the tab that opened it and `page` the key that tab chose,
 * and the page shows only while that tab is selected.
 */
export type PluginsView =
  | { readonly kind: 'list' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'package'; readonly name: string; readonly returnTab?: string }
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'row'; readonly name: string; readonly rowId: string; readonly returnTab?: string }
  | { readonly kind: 'section'; readonly sectionId: string; readonly entryId: string }
  | { readonly kind: 'tabPage'; readonly tab: string; readonly page: string }

/** Minimum width (px) of the My Plugins sidebar rail. */
export const MINE_SIDEBAR_MIN = 228

/** Maximum width (px) of the My Plugins sidebar rail. */
export const MINE_SIDEBAR_MAX = 320

/** localStorage key of the saved My Plugins sidebar width. */
export const MINE_SIDEBAR_WIDTH_STORAGE_KEY = 'dsh.plugin-manager.sidebar-width'

/**
 * Clamp a sidebar width into the desktop drag range `[MINE_SIDEBAR_MIN, MINE_SIDEBAR_MAX]`.
 * @param width - candidate sidebar width in pixels.
 * @returns integer pixel width within the allowed bounds.
 */
export function clampSidebarWidth(width: number): number {
  return Math.min(MINE_SIDEBAR_MAX, Math.max(MINE_SIDEBAR_MIN, Math.round(width)))
}

/** `installed` is the page's own tab; any other value is the id of a `plugins.tab` entry. */
type Navigation = { view: PluginsView; tab: string }

/**
 * Each position keeps its own selection, so navigating one never moves the other. `settingsShown` is true while the
 * Settings occurrence is mounted over the panel; that occurrence then owns the dialogs and notices both would show.
 * Detail tabs, expanded groups, scroll positions, and the sidebar width are shared view state.
 */
type NavigationState = Record<PluginsPosition, Navigation> & {
  settingsShown: boolean
  detailTabs: Record<string, 'overview' | 'settings'>
  expandedGroups: string[]
  navScrollTop: number
  detailScrollTop: number
  sidebarWidth: number | null
}
type NavigationActions = {
  setView: (draft: NavigationState, position: PluginsPosition, view: PluginsView) => void
  setTab: (draft: NavigationState, position: PluginsPosition, tab: string) => void
  reset: (draft: NavigationState, position: PluginsPosition) => void
  enterSettings: (draft: NavigationState) => void
  leaveSettings: (draft: NavigationState) => void
  setDetailTab: (draft: NavigationState, name: string, tab: 'overview' | 'settings') => void
  toggleGroup: (draft: NavigationState, groupId: string) => void
  setNavScrollTop: (draft: NavigationState, top: number) => void
  setDetailScrollTop: (draft: NavigationState, top: number) => void
  setSidebarWidth: (draft: NavigationState, width: number) => void
  openUpgradedPackage: (draft: NavigationState, name: string) => void
  forgetRemovedPackages: (draft: NavigationState, removedNames: readonly string[]) => void
}

const initial = (): Navigation => ({ view: { kind: 'list' }, tab: 'installed' })

/**
 * Create plugin page selection before the first page render.
 * @param savedSidebarWidth - previously persisted sidebar width, or null/undefined to use the default minimum width.
 * @returns the registration-owned navigation store handle.
 */
export function createNavigationStore(savedSidebarWidth?: number | null): EngineStoreHandle<NavigationState, NavigationActions> {
  const sidebarWidth = savedSidebarWidth === undefined || savedSidebarWidth === null ? null : clampSidebarWidth(savedSidebarWidth)
  return defineStore({
    init: (): NavigationState => ({
      panel: initial(),
      settings: initial(),
      settingsShown: false,
      detailTabs: {},
      expandedGroups: [],
      navScrollTop: 0,
      detailScrollTop: 0,
      sidebarWidth,
    }),
    actions: {
      setView: (draft, position, view) => {
        draft[position].view = view
        draft.detailScrollTop = 0
      },
      setTab: (draft, position, tab: string) => { draft[position].tab = tab },
      reset: (draft, position: PluginsPosition) => { draft[position] = initial() },
      enterSettings: (draft) => { draft.settingsShown = true },
      // Leaving the Plugins section starts its next visit at the list, as leaving the panel does.
      leaveSettings: (draft) => { draft.settingsShown = false; draft.settings = initial() },
      setDetailTab: (draft, name: string, tab: 'overview' | 'settings') => { draft.detailTabs[name] = tab },
      toggleGroup: (draft, groupId: string) => {
        const index = draft.expandedGroups.indexOf(groupId)
        if (index >= 0) draft.expandedGroups.splice(index, 1)
        else draft.expandedGroups.push(groupId)
      },
      setNavScrollTop: (draft, top: number) => { draft.navScrollTop = top },
      setDetailScrollTop: (draft, top: number) => { draft.detailScrollTop = top },
      setSidebarWidth: (draft, width: number) => { draft.sidebarWidth = clampSidebarWidth(width) },
      openUpgradedPackage: (draft, name: string) => {
        for (const position of ['panel', 'settings'] as const) {
          draft[position].tab = 'installed'
          if (draft[position].view.kind !== 'package' || draft[position].view.name !== name
            || draft[position].view.returnTab !== undefined) {
            draft[position].view = { kind: 'package', name }
            draft.detailScrollTop = 0
          }
        }
      },
      forgetRemovedPackages: (draft, removedNames: readonly string[]) => {
        for (const position of ['panel', 'settings'] as const) {
          const view = draft[position].view
          if ((view.kind === 'package' || view.kind === 'row') && removedNames.includes(view.name)) {
            draft[position].view = { kind: 'empty' }
            draft.detailScrollTop = 0
          }
        }
      },
    },
  })
}
