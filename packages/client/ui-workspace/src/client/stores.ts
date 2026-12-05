/**
 * The workspace browser's viewing store: the session-list grouping mode,
 * persisted across reloads. Module level exports the factory only (a
 * module-level handle would pin the store identity across plugin reloads);
 * register() receives the factory and the browser derives its PropsStore
 * share from the return type.
 */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import { reconcileManualOrder, type ArchivedFilter } from './tree.ts'
import type { PinOrderSource } from './pin-order.ts'

/** Browser-local order account for the hierarchy-free flat Session list. */
export const FLAT_SESSION_ORDER_KEY = '__flat_session_order__'

/** Session-list grouping mode: sibling Workspace sections, a Workspace tree, or one flat list. */
export type SessionGroupBy = 'workspace' | 'workspace-tree' | 'flat'
/** Session order: creation time, saved manual positions, or current recency. */
export type SessionOrderBy = 'created' | 'manual' | 'updated'

/** One user-created sidebar section; the array position in the store is its display position. */
export type CustomSection = {
  id: string
  name: string
}

/** Workspace browser viewing state persisted across surface remounts and reloads. */
type WorkspaceViewState = {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  /** Explicit group expansion keyed by Workspace identity, including descendants in tree mode. */
  groupExpansion: Record<string, boolean>
  /** Saved manual order per Workspace group plus the browser-local flat-list account. */
  sessionOrderByAccount: Record<string, string[]>
  /** Archived-row visibility; omitted in pre-filter v5 snapshots and read as 'default'. */
  archivedFilter?: ArchivedFilter
  /** Whether the Recents section is folded; omitted in pre-Recents v5 snapshots and read as false. */
  recentsCollapsed?: boolean
  /** User-created sections in display order; omitted in pre-section v5 snapshots and read as empty. */
  customSections?: CustomSection[]
  /**
   * Section id by member row key (`session:<id>` or `workspace:<id>`); omitted in
   * pre-section v5 snapshots and read as empty. Unlisted rows keep their default place.
   */
  sectionMembers?: Record<string, string>
  /**
   * Dragged Pinned section order, independent of the Session order mode;
   * omitted in pre-Pinned-section v5 snapshots and read as empty.
   */
  pinnedSessionOrder?: string[]
  /** Workspaces listed before the others in Host order; omitted in pre-pin v5 snapshots and read as none. */
  pinnedWorkspaceIds?: string[]
}

/**
 * Annotation twin of the actions literal below (the export needs a declared
 * return type); drift fails assignability at the defineStore call.
 */
type WorkspaceViewActions = {
  setGroupBy: (draft: WorkspaceViewState, mode: SessionGroupBy) => void
  setOrderBy: (
    draft: WorkspaceViewState,
    mode: SessionOrderBy,
    initialOrders: Readonly<Record<string, readonly string[]>>,
  ) => void
  setGroupExpanded: (draft: WorkspaceViewState, key: string, expanded: boolean) => void
  retainAccountKeys: (draft: WorkspaceViewState, workspaceKeys: readonly string[]) => void
  syncSessionOrders: (
    draft: WorkspaceViewState,
    orders: Readonly<Record<string, readonly string[]>>,
  ) => void
  setSessionOrder: (
    draft: WorkspaceViewState,
    accountKey: string,
    order: readonly string[],
    initialOrders: Readonly<Record<string, readonly string[]>>,
  ) => void
  setPinnedSessionOrder: (draft: WorkspaceViewState, order: readonly string[]) => void
  pinSessionOrder: (draft: WorkspaceViewState, sessionId: string) => void
  placeForkOrder: (
    draft: WorkspaceViewState,
    childId: string,
    sourceId: string,
    accountKeys: readonly string[],
    source: PinOrderSource,
  ) => void
  setArchivedFilter: (draft: WorkspaceViewState, filter: ArchivedFilter) => void
  setRecentsCollapsed: (draft: WorkspaceViewState, collapsed: boolean) => void
  createSection: (draft: WorkspaceViewState, name: string, memberKey?: string) => void
  renameSection: (draft: WorkspaceViewState, sectionId: string, name: string) => void
  deleteSection: (draft: WorkspaceViewState, sectionId: string) => void
  moveToSection: (draft: WorkspaceViewState, memberKey: string, sectionId: string | null) => void
  setWorkspacePinned: (draft: WorkspaceViewState, workspaceId: string, pinned: boolean) => void
}

/** Copy read-only projections into the persisted mutable store representation. */
function copySessionOrders(
  orders: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  return Object.fromEntries(Object.entries(orders).map(([key, order]) => [key, [...order]]))
}

/**
 * Create the workspace browser viewing store handle.
 * @returns the store handle (spec + type + identity + factory in one).
 */
export function createWorkspaceViewStore(): EngineStoreHandle<WorkspaceViewState, WorkspaceViewActions> {
  return defineStore({
    init: (): WorkspaceViewState => ({
      groupBy: 'workspace',
      orderBy: 'updated',
      groupExpansion: {},
      sessionOrderByAccount: {},
      archivedFilter: 'default',
      recentsCollapsed: false,
      pinnedWorkspaceIds: [],
    }),
    persist: 'dsh.workspace.view.v5',
    actions: {
      setGroupBy: (d, mode: SessionGroupBy) => { d.groupBy = mode },
      setOrderBy: (d, mode: SessionOrderBy, initialOrders) => {
        if (mode === d.orderBy) return
        d.sessionOrderByAccount = mode === 'manual' ? copySessionOrders(initialOrders) : {}
        d.orderBy = mode
      },
      setGroupExpanded: (d, key: string, expanded: boolean) => { d.groupExpansion[key] = expanded },
      retainAccountKeys: (d, workspaceKeys: readonly string[]) => {
        const retained = new Set(workspaceKeys)
        d.groupExpansion = Object.fromEntries(
          Object.entries(d.groupExpansion).filter(([key]) => retained.has(key)),
        )
        d.sessionOrderByAccount = Object.fromEntries(
          Object.entries(d.sessionOrderByAccount).filter(([key]) => retained.has(key)),
        )
        d.pinnedWorkspaceIds = (d.pinnedWorkspaceIds ?? []).filter(key => retained.has(key))
        delete (d as WorkspaceViewState & { sessionUpdatedAtByAccount?: unknown }).sessionUpdatedAtByAccount
      },
      syncSessionOrders: (d, orders) => {
        if (d.orderBy !== 'manual') return
        Object.assign(d.sessionOrderByAccount, copySessionOrders(orders))
      },
      setSessionOrder: (d, accountKey, order, initialOrders) => {
        if (d.orderBy !== 'manual') d.sessionOrderByAccount = copySessionOrders(initialOrders)
        else Object.assign(d.sessionOrderByAccount, copySessionOrders(initialOrders))
        d.orderBy = 'manual'
        d.sessionOrderByAccount[accountKey] = [...order]
      },
      setPinnedSessionOrder: (d, order) => { d.pinnedSessionOrder = [...order] },
      // A newly pinned Session drops its stale saved slot, so it leads the Pinned section.
      pinSessionOrder: (d, sessionId) => {
        d.pinnedSessionOrder = (d.pinnedSessionOrder ?? []).filter(id => id !== sessionId)
      },
      placeForkOrder: (d, childId, sourceId, accountKeys, source) => {
        if (d.orderBy !== 'manual') return
        const selected = new Set(accountKeys)
        for (const [key, members] of Object.entries(source.members)) {
          if (!selected.has(key) || d.sessionOrderByAccount[key]?.includes(childId)) continue
          const order: string[] = reconcileManualOrder(members, d.sessionOrderByAccount[key], source.summaries, source.rowState)
            .filter(id => id !== childId)
          const at = order.indexOf(sourceId)
          if (at === -1) continue
          d.sessionOrderByAccount[key] = [...order.slice(0, at), childId, ...order.slice(at)]
        }
      },
      setArchivedFilter: (d, filter: ArchivedFilter) => { d.archivedFilter = filter },
      setRecentsCollapsed: (d, collapsed: boolean) => { d.recentsCollapsed = collapsed },
      createSection: (d, name: string, memberKey?: string) => {
        const sections = d.customSections ?? []
        // Ids only need to be unique among current sections; deletion drops every member reference.
        const id = String(Math.max(0, ...sections.map(section => Number(section.id))) + 1)
        d.customSections = [...sections, { id, name }]
        if (memberKey !== undefined) d.sectionMembers = { ...d.sectionMembers, [memberKey]: id }
      },
      renameSection: (d, sectionId: string, name: string) => {
        const section = d.customSections?.find(candidate => candidate.id === sectionId)
        if (section !== undefined) section.name = name
      },
      deleteSection: (d, sectionId: string) => {
        d.customSections = (d.customSections ?? []).filter(section => section.id !== sectionId)
        d.sectionMembers = Object.fromEntries(
          Object.entries(d.sectionMembers ?? {}).filter(([, id]) => id !== sectionId),
        )
      },
      moveToSection: (d, memberKey: string, sectionId: string | null) => {
        if (sectionId === null) {
          d.sectionMembers = Object.fromEntries(Object.entries(d.sectionMembers ?? {}).filter(([key]) => key !== memberKey))
        } else if (d.customSections?.some(section => section.id === sectionId) === true) {
          d.sectionMembers = { ...d.sectionMembers, [memberKey]: sectionId }
        }
      },
      setWorkspacePinned: (d, workspaceId: string, pinned: boolean) => {
        const others = (d.pinnedWorkspaceIds ?? []).filter(id => id !== workspaceId)
        d.pinnedWorkspaceIds = pinned ? [...others, workspaceId] : others
      },
    },
  })
}

/** The bound write set of one viewing-store instance (what the UiWorkspace service drives). */
export type WorkspaceViewStoreActions = ReturnType<ReturnType<typeof createWorkspaceViewStore>['create']>['actions']
