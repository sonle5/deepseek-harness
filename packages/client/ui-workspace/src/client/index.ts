import { IconEditOutlineRegular, IconTrashOutlineRegular, IconPinFillRegular, IconPinOutlineRegular, IconUnarchiveOutlineRegular, IconArchiveOutlineRegular, IconBranchOutlineRegular, IconCopyOutlineRegular, IconLinkOutlineRegular, IconMailReadOutlineRegular, IconMailUnreadOutlineRegular, IconLayersOutlineRegular, IconPlusOutlineRegular, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SessionMenu } from './session-actions/SessionMenu.tsx'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
/**
 * Registers workspace browsing and selection in the sidebar, conversation and reusable picker.
 * Built-in actions use context menus. External React entries keep the Session menu slot.
 * @see [Session row actions](../../README.md#session-row-actions)
 */
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import type { Context } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type { WorkspaceNavigationConfig } from '../types.ts'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions, SessionForkError } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  IWorkspaces, SessionActivity, WorkspaceArchiveError, WorkspaceId, WorkspaceSnapshot,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { RemoteEndpoint } from '@deepseek-ai/dsh-api-remote-access/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: pulls the Controller service merges.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: pulls the Session root standard-hook merge.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// Type-only: pulls the useSessionStatus root standard-hook merge.
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import {
  type ArchiveSessionInjected, type DirectoryFlowSlotName, type EditProjectDialogInjected, type ForkSessionInjected,
  menuOpenStateFactory, type MoveSessionInjected,
  type PinSessionInjected,
  type SessionArchiveConfirmInjected, type SessionArchiveConfirmRequest, type SessionArchiveConfirmTarget,
  type SessionDeleteConfirmInjected, type SessionDeleteConfirmRequest,
  type RenameSessionInjected, type RowToast, type RowToastInjected, type RowToastState, type SessionRenameDialogInjected,
  type WorkspaceActionRequest, type SectionActionRequest, type SessionIdInjected, type SessionSearchActionInjected,
  type WorkspaceBrowserInjected,
  type WorkspacePickerInjected,
} from './contract/slots.ts'
import { EditProjectDialog } from './EditProjectDialog.tsx'
import { createWorkspaceShortcutControls, installWorkspaceShortcuts } from './shortcuts.ts'
import { UiWorkspaceService } from './navigation.ts'
import { createWorkspaceViewStore } from './stores.ts'
import { EMPTY_SELECTION, selectSession, selectionTargets, type SessionSelection } from './selection.ts'
import { SessionSearchAction } from './rows/SessionSearchAction.tsx'
import { WorkspaceBrowser } from './rows/WorkspaceBrowser.tsx'
import { ArchiveSessionRowButton, SessionArchiveConfirmDialog } from './session-actions/ArchiveSession.tsx'
import { SessionDeleteConfirmDialog } from './session-actions/DeleteSession.tsx'
import { derive } from './session-actions/derived.ts'
import { startAutoArchive } from './auto-archive.ts'
import { AutoArchiveRow, type AutoArchiveRowInjected } from './settings/AutoArchiveRow.tsx'
import { registerSessionMenus } from './session-actions/context-menus.tsx'
import { PinSessionRowButton } from './session-actions/PinSession.tsx'
import { SessionRenameDialog } from './session-actions/RenameSession.tsx'
import { RowActionToast } from './session-actions/RowActionToast.tsx'
import { registerToasts } from './toast/register.ts'
import { registerSectionMenus } from './section-menus.ts'
import { desktopThreadLinks, openThreadLinks, registerCopyThreadLinkCommand } from './thread-links.ts'
import { WorkspacePicker, WorkspacePickerFactory } from './WorkspacePicker.tsx'
import { en, ja, es, fr, de, ru, pt, zh, type WorkspaceKey } from './locales.ts'

export type { StartSessionOptions, UiWorkspace } from './navigation.ts'
export type {
  DirectoryFlowOwnerProps, DirectoryFlowSlotName, DirectoryPickingHooks, DirectoryPickingInjected,
  MenuOpenState, RowToast, SessionDragType, SessionRenameTarget, SessionRowOwnerProps, UseMenuOpenState, WorkspaceBrowserInjected,
  SessionRowScheduleOwnerProps, SessionSearchActionInjected, SessionSearchActionProps,
  WorkspaceBrowserProps, WorkspaceHeaderActionOwnerProps,
  WorkspacePickerInjected, WorkspacePickerInput, WorkspacePickerProps,
} from './contract/slots.ts'
export type { WorkspaceKey } from './locales.ts'

/** Localized follow-up text for the existing archive notice. */
export interface ArchiveNotice {
  readonly text: string
  readonly tone: 'success' | 'warning'
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Replace the archive notice with a localized follow-up description.
     * @param sessionId - Session whose archive has succeeded.
     * @param next - fallback to the remaining notice providers.
     * @mode waterfall
     */
    'workspace/archive-notice'(sessionId: SessionId, next: () => Promise<ArchiveNotice | undefined>): Promise<ArchiveNotice | undefined>
    /**
     * Replace the archive notice when an admitted background operation fails.
     * @param sessionId - Session whose successful archive remains in effect.
     * @param text - localized failure and recovery guidance.
     * @mode emit
     */
    'workspace/archive-followup-failed'(sessionId: SessionId, text: string): void
    /**
     * Restore the plain archive notice when an announced follow-up ended without acting.
     * @param sessionId - Session whose successful archive remains in effect.
     * @mode emit
     */
    'workspace/archive-followup-settled'(sessionId: SessionId): void
    /**
     * Announce the Sessions one Workspace archive action archived. The action's own notice reports
     * only the count; listeners own any per-Session follow-up and report failures through
     * `workspace/archive-followup-failed`.
     * @param sessionIds - Sessions this action archived, in Workspace order; never empty.
     * @mode emit
     */
    'workspace/sessions-archived'(sessionIds: readonly SessionId[]): void
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface GlobalStandardProps {
    /** Selector hook over the pure Workspace Controller snapshot. */
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
    /** Whether the current Peer may call `action` on one Workspace resource. */
    useWorkspaceAccess: (workspaceId: WorkspaceId, action: RemoteEndpoint) => boolean
  }

  interface LocaleNamespaceMap {
    /** The workspace browsing region and pick/create flow copy. */
    workspace: WorkspaceKey
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    workspaceOperation: unknown
    /** Recently viewed Sessions kept receiving history after leaving the main view. */
    recentViews: unknown
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'workspace'
/** Host settings namespace of this plugin's Config. */
const SETTINGS_NAMESPACE = 'ui-workspace'

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * the ui-sidebar / ui-conversation applies, whose activation order relative
 * to this one is NOT constrained: dsh.client.inject edges are informational
 * (loading/prefetch metadata, never apply sequencing) and neither owner
 * provides a waitable service. apply therefore depends on each slot
 * declaration through `slots.inject()` instead of assuming order.
 * `uiSession.sessionStatus` provides the `useSessionStatus` hook the browser rows render with, so the plugin unloads
 * and reloads with it.
 */
export const inject = ['contextMenus',
  'slots', 'sessions', 'workspaces', 'locale', 'remote', 'remote:directoryPicker', 'remote:session', 'layout', 'shortcuts', 'remoteAccess',
  'uiSession', 'uiSession:sessionStatus',
]

/**
 * Register the browser and picker once their slot declarations are on the
 * ledger. Inject factories return plain callbacks; data reads use the
 * framework's global hooks.
 * @param ctx - client root context.
 * @param config - Host-synced navigation configuration.
 */
export function apply(ctx: Context, config: SyncedConfig<WorkspaceNavigationConfig>): void {
  const sessions = ctx.get('sessions') as ISessions
  const workspaces = ctx.get('workspaces') as IWorkspaces
  // One viewing-store instance, created here as ui-layout does for its layout
  // store: the browser declares the handle, and the UiWorkspace service writes
  // view order through the same instance the renderer hands the browser.
  const viewHandle = createWorkspaceViewStore()
  const viewInstance = viewHandle.create()
  const viewStore: typeof viewHandle = { ...viewHandle, create: () => viewInstance }
  const rowToast = createSnapshotStore<RowToastState | null>(null)
  let toastSeq = 0
  const notify = (toast: RowToast): void => { rowToast.set({ ...toast, seq: ++toastSeq }) }
  // The Edit workspace dialog answers one request at a time; a later request replaces an open one.
  const editProjectRequest = createSnapshotStore<WorkspaceId | null>(null)
  const requestProjectEdit = (workspaceId: WorkspaceId): void => {
    if (!ctx.remoteAccess.source('workspace', workspaceId, 'workspace/rename').getSnapshot()) return
    editProjectRequest.set(workspaceId)
  }
  const uiWorkspace = new UiWorkspaceService(
    ctx, ctx.remote.directoryPicker, workspaces, sessions, viewInstance.actions, notify, config.recentViewLimit,
    requestProjectEdit,
  )
  ctx.slots.provideRoot({
    hooks: { workspaces: workspaces.list },
    keyedHooks: {
      workspaceAccess: (workspaceId, action) => action === undefined
        ? undefined
        : ctx.remoteAccess.source('workspace', workspaceId, action),
    },
  })
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-workspace: dictionaries')
  const shortcutControls = createWorkspaceShortcutControls()

  const searchSessions: WorkspaceBrowserInjected['searchSessions'] = async (query, signal) => {
    const result = await sessions.search(query, signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }

  // Stable per-surface occupancy sources (the renderer's hook cache keys by
  // source identity): true while the surface's directory-flow hole is filled.
  const flowSource = (hole: DirectoryFlowSlotName): HostObservable<boolean> => ({
    getSnapshot: () => ctx.slots.entries(hole).length > 0,
    subscribe: listener => ctx.slots.subscribe(hole, listener),
  })
  const browserFlowSource = flowSource('sidebar.workspaces.directoryFlow')
  // The header renders its action list, and makes room for it, only while the list holds an entry.
  const headerActionCount: HostObservable<number> = {
    getSnapshot: () => ctx.slots.entries('sidebar.workspaces.header.action').length,
    subscribe: listener => ctx.slots.subscribe('sidebar.workspaces.header.action', listener),
  }
  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }
  const pickerFlowSource = flowSource('conversation.hero.workspace.directoryFlow')
  const factoryFlowSource = flowSource('workspace.picker.directoryFlow')
  const dialogsFlowSource = flowSource('workspace.dialogs.directoryFlow')
  const openSession: WorkspaceBrowserInjected['open'] = (sessionId) => {
    uiWorkspace.openSession(sessionId)
  }
  // Registry-global sets as Sets, rebuilt only when the Workspace snapshot changes.
  const pinnedSet = derive(workspaces.list, snapshot => new Set<SessionId>(snapshot.pinnedSessionIds))
  const archivedSet = derive(workspaces.list, snapshot => new Set<SessionId>(snapshot.archivedSessionIds))
  const markSession = (sessionId: SessionId, unread: boolean): void => {
    ctx.uiSession.sessionStatus.mark(sessionId, unread).catch(() => { notify({ kind: 'readingFailed' }) })
  }
  // Plugin-private facts the row actions and their overlay surfaces share:
  // the pending rename request and the notice on display. Each business
  // writes through its own injected callback and the surface reads through
  // its bound hook.
  const renameRequest = derive(shortcutControls.state, state => state.renameTarget)
  const archiveRequest = createSnapshotStore<SessionArchiveConfirmRequest | null>(null)
  const sessionSelection = createSnapshotStore<SessionSelection>(EMPTY_SELECTION)
  const clearSessionSelection = (): void => {
    if (sessionSelection.getSnapshot() !== EMPTY_SELECTION) sessionSelection.set(EMPTY_SELECTION)
  }
  // The rows one row's archive or restore applies to; acting on a selected row drops the selection.
  const targetsOf = (sessionId: SessionId): readonly SessionId[] => {
    const selection = sessionSelection.getSnapshot()
    const targets = selectionTargets(selection, sessionId, workspaces.list.getSnapshot().archivedSessionIds)
    if (selection.ids.includes(sessionId)) clearSessionSelection()
    return targets
  }
  const requestSessionRename = shortcutControls.rename
  const restoreSession = (sessionId: SessionId): void => {
    uiWorkspace.unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }
  const unarchiveSession = (sessionId: SessionId): void => {
    for (const id of targetsOf(sessionId)) restoreSession(id)
  }
  const renameSession: SessionRenameDialogInjected['renameSession'] = async (sessionId, title) => {
    const result = await sessions.using(
      sessionId,
      { source: 'workspaceOperation' },
      reference => reference.binding.session.rename(title),
    )
    if (!result.ok) throw new Error(result.error.message)
  }
  const pinInjected = (): PinSessionInjected => ({
    hooks: { pinned: pinnedSet, archived: archivedSet },
    // Pin failures surface as a notice: nothing else on the surface moves, so
    // a silent failure would read as a dead action.
    pinSession: (sessionId) => {
      uiWorkspace.pinSession(sessionId).catch(() => { notify({ kind: 'pinFailed' }) })
    },
    unpinSession: (sessionId) => {
      uiWorkspace.unpinSession(sessionId).catch(() => { notify({ kind: 'unpinFailed' }) })
    },
  })
  ctx.on('workspace/archive-followup-failed', (sessionId, text) => {
    if (archivedSet.getSnapshot().has(sessionId)) notify({ kind: 'archived', sessionId, message: text, tone: 'warning' })
  })
  ctx.on('workspace/archive-followup-settled', (sessionId) => {
    if (archivedSet.getSnapshot().has(sessionId)) notify({ kind: 'archived', sessionId })
  })
  const archiveNotice = async (sessionId: SessionId, kind: 'archived' | 'stoppedAndArchived'): Promise<void> => {
    let message: ArchiveNotice | undefined
    try {
      message = await ctx.waterfall('workspace/archive-notice', sessionId, () => Promise.resolve(undefined))
    } catch (error) {
      console.warn('session archive notice unavailable:', error)
    }
    notify({ kind, sessionId, ...message === undefined ? {} : { message: message.text, tone: message.tone } })
  }
  // One notice for what an archive request archived: a single Session keeps
  // its follow-up text; several share one count notice whose undo restores all.
  const archivedNotice = async (sessionIds: readonly SessionId[], kind: 'archived' | 'stoppedAndArchived'): Promise<void> => {
    const [only, ...rest] = sessionIds
    if (rest.length > 0) notify({ kind: 'archivedMany', sessionIds })
    else if (only !== undefined) await archiveNotice(only, kind)
  }
  // Settle one Host archive per Session, each paired with its own Session id.
  // Requests run in sequence: the Workspace model applies a reply's local pin
  // drop only while no later archive request is pending.
  const archiveEach = async (sessionIds: readonly SessionId[], stopActivity: boolean) => {
    const results: ({ sessionId: SessionId; ok: true } | { sessionId: SessionId; ok: false; reason: unknown })[] = []
    for (const sessionId of sessionIds) {
      const request = stopActivity ? uiWorkspace.archiveSession(sessionId, { stopActivity }) : uiWorkspace.archiveSession(sessionId)
      results.push(await request.then(
        () => ({ sessionId, ok: true as const }),
        (reason: unknown) => ({ sessionId, ok: false as const, reason }),
      ))
    }
    return results
  }
  // Archive preserves the log and the account position, so quiet Sessions
  // need no confirmation; the notice offers undo and the archived filter.
  // The Host's refusal for running work is the one case that asks first:
  // one confirmation names every refused Session's work and offers to stop it.
  const archiveSessions = (sessionIds: readonly SessionId[]): void => {
    void archiveEach(sessionIds, false).then(async (results) => {
      const archived: SessionId[] = []
      const refused: SessionArchiveConfirmTarget[] = []
      for (const result of results) {
        const { sessionId } = result
        if (result.ok) {
          archived.push(sessionId)
          continue
        }
        const activity = activeSessionRefusal(result.reason)
        if (activity === undefined) console.warn('session archive rejected:', result.reason)
        else refused.push({ sessionId, displayTitle: sessions.list.getSnapshot().byId[sessionId]?.displayTitle ?? sessionId, activity })
      }
      if (refused.length > 0) archiveRequest.set({ sessions: refused })
      await archivedNotice(archived, 'archived')
    })
  }
  const archiveInjected = (): ArchiveSessionInjected => ({
    hooks: { archived: archivedSet },
    archiveSession: (sessionId) => { archiveSessions(targetsOf(sessionId)) },
    unarchiveSession,
  })
  installWorkspaceShortcuts(ctx, uiWorkspace, shortcutControls, archiveInjected().archiveSession,
    (reason) => { notify({ kind: 'shortcutForkFailed', reason }) }, markSession)
  // Permanent delete asks once per batch: the dialog names the Session or
  // counts and lists the batch, says it cannot be undone, and warns when a
  // running turn will stop.
  const deleteRequest = createSnapshotStore<SessionDeleteConfirmRequest | null>(null)
  const requestSessionDelete = (sessionId: SessionId): void => {
    const targets = targetsOf(sessionId)
    const summary = sessions.list.getSnapshot().byId
    deleteRequest.set({
      sessions: targets.map(id => ({
        sessionId: id,
        displayTitle: summary[id]?.displayTitle ?? id,
        running: summary[id]?.running === true,
      })),
    })
  }
  const deleteConfirmInjected = (): SessionDeleteConfirmInjected => ({
    hooks: { deleteRequest },
    settleSessionDelete: () => { deleteRequest.set(null) },
    deleteSessions: async (sessionIds) => {
      const failure = await uiWorkspace.deleteSessions(sessionIds)
      if (failure === undefined) notify({ kind: 'deletedMany', sessionIds: [...sessionIds] })
      else throw failure
    },
  })
  const archiveConfirmInjected = (): SessionArchiveConfirmInjected => ({
    hooks: { archiveRequest },
    settleSessionArchive: () => { archiveRequest.set(null) },
    stopAndArchiveSessions: async (sessionIds) => {
      const results = await archiveEach(sessionIds, true)
      await archivedNotice(results.filter(result => result.ok).map(result => result.sessionId), 'stoppedAndArchived')
      const failure = results.find(result => !result.ok)
      if (failure !== undefined) throw failure.reason
    },
  })
  const forkInjected = (): ForkSessionInjected => ({
    forkSession: (sessionId) => {
      uiWorkspace.forkSession(sessionId, (childId) => {
        ctx.get('productAnalytics')?.track('branch_session_click', { session_id: childId, parent_session_id: sessionId, click_position: 'sidebar' })
      }, { allowMigration: false }).catch((error: unknown) => {
        if (error instanceof Error && error.name === 'SessionForkError'
          && (error as SessionForkError).rpcError.code === 'session/migration-required') {
          notify({ kind: 'forkRequiresOpen', sessionId })
        }
      })
    },
  })
  const threadLinks = desktopThreadLinks()
  if (threadLinks !== undefined) openThreadLinks(ctx, threadLinks, sessions, workspaces, openSession, notify)
  const moveInjected = (): MoveSessionInjected => ({
    moveSession: (sessionId, workspaceId) => {
      uiWorkspace.moveSession(sessionId, workspaceId).then((failure) => {
        if (failure === undefined) return
        notify({
          kind: 'moveFailed',
          reason: failure.code === 'session/move-unavailable' ? failure.details.reason : 'failed',
        })
      }, () => { notify({ kind: 'moveFailed', reason: 'failed' }) })
    },
  })
  const sessionIdInjected = (): SessionIdInjected => ({
    copySessionId: async (sessionId) => {
      const copied = await writeClipboard(sessionId)
      notify({ kind: copied ? 'sessionIdCopied' : 'sessionIdCopyFailed' })
    },
    ...threadLinks === undefined ? {} : {
      copyThreadLink: async (sessionId: SessionId) => {
        const copied = await threadLinks.copy(sessionId).catch((error: unknown) => {
          console.warn('thread link copy rejected:', error)
          return false
        })
        notify({ kind: copied ? 'threadLinkCopied' : 'sessionIdCopyFailed' })
      },
    },
  })
  const { copyThreadLink } = sessionIdInjected()
  if (copyThreadLink !== undefined) registerCopyThreadLinkCommand(ctx, sessions, copyThreadLink)
  const renameInjected = (): RenameSessionInjected => ({ requestSessionRename })
  const renameDialogInjected = (): SessionRenameDialogInjected => ({
    hooks: { renameRequest },
    settleSessionRename: shortcutControls.closeRename,
    renameSession,
  })
  const toastActions = {
    undoArchive: restoreSession,
    showArchived: () => { viewInstance.actions.setArchivedFilter('show') },
    openForkSource: (sessionId: SessionId) => {
      if (workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) {
        notify({ kind: 'archivedNotOpenable' })
        return
      }
      openSession(sessionId)
    },
  }
  registerToasts(ctx, viewStore, toastActions)
  const rowToastInjected = (): Pick<RowToastInjected, 'hooks' | 'dismissToast'> => ({
    hooks: { toast: rowToast },
    dismissToast: () => { rowToast.set(null) },
  })
  const workspaceActionRequest = createSnapshotStore<WorkspaceActionRequest | null>(null)
  const requestWorkspaceDelete = (workspaceId: WorkspaceId, displayTitle: string): void => {
    const workspace = workspaces.list.getSnapshot().items.find(row => row.workspaceId === workspaceId)
    if (workspace === undefined || !ctx.remoteAccess.source('workspace', workspaceId, 'workspace/delete').getSnapshot()) return
    workspaceActionRequest.set({ action: 'delete', workspaceId, displayTitle })
  }
  const editProjectInjected = (): EditProjectDialogInjected => ({
    hooks: {
      editProjectRequest, directoryFlow: dialogsFlowSource, hostInfo,
      environments: workspaces.environments, unavailableDirectories: workspaces.unavailableDirectories,
    },
    settleEditProject: () => { editProjectRequest.set(null) },
    checkFolders: (resources) => { void workspaces.checkResources(resources) },
    saveProject: async ({ workspaceId, defaultEnvironmentId }, change) => {
      if (change.title !== undefined) await workspaces.rename(workspaceId, change.title)
      if (change.resources === undefined) return
      await workspaces.updateEnvironment(defaultEnvironmentId, change.resources)
      // A blank Session stays in the folder it was created in, so the New Session page moves to the main folder.
      uiWorkspace.realignBlank(workspaceId)
    },
  })
  ctx.slots.inject('contextMenu.icon', function* () {
    for (const [key, Icon] of Object.entries({
      'workspace.rename': IconEditOutlineRegular, 'workspace.delete': IconTrashOutlineRegular,
      'workspace.pin': IconPinOutlineRegular, 'workspace.unpin': IconPinFillRegular,
      'workspace.archive': IconArchiveOutlineRegular, 'workspace.unarchive': IconUnarchiveOutlineRegular,
      'workspace.fork': IconBranchOutlineRegular, 'workspace.copy': IconCopyOutlineRegular, 'workspace.link': IconLinkOutlineRegular,
      'workspace.move': IconFolderOpenOutlineRegular,
      'workspace.markRead': IconMailReadOutlineRegular, 'workspace.markUnread': IconMailUnreadOutlineRegular,
      'workspace.section': IconLayersOutlineRegular, 'workspace.newSection': IconPlusOutlineRegular,
    })) yield ctx.slots.register({ name: 'contextMenu.icon', key }, Icon)
  })
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.edit', target: 'workspace', order: 100,
    resolve: ({ workspaceId }) => ctx.remoteAccess.source('workspace', workspaceId, 'workspace/rename').getSnapshot()
      ? [{ id: 'edit', label: ctx.locale.bind(NS)('project.edit'), icon: { key: 'workspace.rename' }, run: () => { requestProjectEdit(workspaceId) } }] : [],
  }), 'workspace: edit project menu action')
  // The Workspace's own listed chats; nested Workspaces keep theirs and archived chats are excluded.
  const projectSessions = (workspaceId: WorkspaceId): SessionId[] => {
    const { items, archivedSessionIds } = workspaces.list.getSnapshot()
    const { byId } = sessions.list.getSnapshot()
    return (items.find(row => row.workspaceId === workspaceId)?.sessionIds ?? []).filter((sessionId) => {
      const row = byId[sessionId]
      return row !== undefined && !row.blank && row.origin !== 'subagent' && !archivedSessionIds.includes(sessionId)
    })
  }
  const permitted = (sessionIds: readonly SessionId[], action: RemoteEndpoint): SessionId[] =>
    sessionIds.filter(sessionId => ctx.remoteAccess.source('session', sessionId, action).getSnapshot())
  const unreadSessions = (workspaceId: WorkspaceId): SessionId[] => {
    const statuses = ctx.uiSession.sessionStatus.getSnapshot()
    return permitted(projectSessions(workspaceId), 'sessionStatus/mark')
      .filter(sessionId => statuses.get(sessionId)?.completionUnread === true)
  }
  // A batch action appears while at least one listed chat grants it, and is disabled while none qualifies.
  const batchOffered = (workspaceId: WorkspaceId, action: RemoteEndpoint): boolean =>
    permitted(projectSessions(workspaceId), action).length > 0
  const projectSources = (workspaceId: WorkspaceId, action: RemoteEndpoint) => [
    workspaces.list, sessions.list, ctx.uiSession.sessionStatus, ctx.locale,
    ...projectSessions(workspaceId).map(sessionId => ctx.remoteAccess.source('session', sessionId, action)),
  ]
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.pin', target: 'workspace', order: 50,
    observe: ({ workspaceId }) => [viewInstance, ctx.locale, ctx.remoteAccess.source('workspace', workspaceId, 'workspace/insertBefore')],
    resolve: ({ workspaceId }) => {
      // A pin reorders the list, so it follows the Workspace's reorder grant.
      if (!ctx.remoteAccess.source('workspace', workspaceId, 'workspace/insertBefore').getSnapshot()) return []
      const pinned = viewInstance.getSnapshot().pinnedWorkspaceIds?.includes(workspaceId) === true
      return [{
        id: 'pin', label: ctx.locale.bind(NS)(pinned ? 'menu.unpinWorkspace' : 'menu.pinWorkspace'),
        icon: { key: pinned ? 'workspace.unpin' : 'workspace.pin' },
        run: () => { viewInstance.actions.setWorkspacePinned(workspaceId, !pinned) },
      }]
    },
  }), 'workspace: pin menu action')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.read-state', target: 'workspace', order: 255,
    observe: ({ workspaceId }) => [...projectSources(workspaceId, 'sessionStatus/mark'), ctx.uiSession.sessionStatus.readingReady],
    resolve: ({ workspaceId }) => batchOffered(workspaceId, 'sessionStatus/mark') ? [{
      id: 'mark-read', label: ctx.locale.bind(NS)('menu.markWorkspaceRead'), icon: { key: 'workspace.markRead' },
      disabled: unreadSessions(workspaceId).length === 0 || !ctx.uiSession.sessionStatus.readingReady.getSnapshot(),
      run: () => {
        // One notice covers every failed write in the batch.
        void Promise.allSettled(unreadSessions(workspaceId).map(id => ctx.uiSession.sessionStatus.mark(id, false)))
          .then((results) => { if (results.some(result => result.status === 'rejected')) notify({ kind: 'readingFailed' }) })
      },
    }] : [],
  }), 'workspace: mark all read menu action')
  // Archives every unarchived Session of the Workspace regardless of the current
  // list filter; a Host refusal for running work archives none of them.
  const archiveAllSessions = (workspaceId: WorkspaceId): void => {
    uiWorkspace.archiveAllSessions(workspaceId).then((archived) => {
      notify({ kind: 'workspaceSessionsArchived', count: archived.length })
      if (archived.length > 0) ctx.emit('workspace/sessions-archived', archived)
    }).catch((reason: unknown) => {
      // Client plugin bundles do not share error-class identity, so the check goes by name.
      const failure = reason instanceof Error && reason.name === 'WorkspaceArchiveError'
        ? (reason as WorkspaceArchiveError).rpcError
        : undefined
      if (failure?.code === 'workspace/sessions-active') {
        notify({ kind: 'workspaceSessionsActive', count: failure.details.sessions.length })
        return
      }
      console.warn('workspace sessions archive rejected:', reason)
      notify({ kind: 'workspaceSessionsArchiveFailed' })
    })
  }
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.archiveAllSessions', target: 'workspace', order: 250,
    resolve: ({ workspaceId }) => {
      if (!ctx.remoteAccess.source('workspace', workspaceId, 'workspace/archiveAllSessions').getSnapshot()) return []
      const snapshot = workspaces.list.getSnapshot()
      const archived = new Set(snapshot.archivedSessionIds)
      const members = snapshot.items.find(row => row.workspaceId === workspaceId)?.sessionIds ?? []
      return [{ id: 'archiveAllSessions', label: ctx.locale.bind(NS)('menu.archiveAllSessions'),
        icon: { key: 'workspace.archive' }, disabled: members.every(id => archived.has(id)),
        run: () => { archiveAllSessions(workspaceId) } }]
    },
  }), 'workspace: archive sessions menu action')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.delete', target: 'workspace', order: 300,
    resolve: ({ workspaceId, displayTitle }) => ctx.remoteAccess.source('workspace', workspaceId, 'workspace/delete').getSnapshot()
      ? [{ id: 'delete', label: ctx.locale.bind(NS)('delete.workspace'), icon: { key: 'workspace.delete' }, danger: true, separatorBefore: true,
        run: () => { requestWorkspaceDelete(workspaceId, displayTitle) } }] : [],
  }), 'workspace: delete menu action')
  const sectionActionRequest = createSnapshotStore<SectionActionRequest | null>(null)
  registerSectionMenus(ctx, viewInstance, (request) => { sectionActionRequest.set(request) })
  const browserInjected = (): WorkspaceBrowserInjected => ({
    settleWorkspaceAction: () => { workspaceActionRequest.set(null) },
    requestSectionAction: (request) => { sectionActionRequest.set(request) },
    settleSectionAction: () => { sectionActionRequest.set(null) },
    // Explicit group actions keep their target; unscoped New Session inherits
    // the current Session Workspace before the recent-Workspace fallback.
    startSession: (workspaceId, options) => { uiWorkspace.startSession(workspaceId, options) },
    open: openSession,
    searchSessions,
    searchResultLimit: sessions.searchResultLimit,
    requestSessionRename,
    notifyArchivedNotOpenable: () => { notify({ kind: 'archivedNotOpenable' }) },
    deleteWorkspace: async (workspaceId) => { await workspaces.delete(workspaceId) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    unarchiveSession: async (sessionId) => { await uiWorkspace.unarchiveSession(sessionId) },
    createWorkspace: input => workspaces.create(input),
    ...moveInjected(),
    requestSearch: shortcutControls.search,
    requestAddWorkspace: shortcutControls.add,
    closeAddWorkspace: shortcutControls.closeAdd,
    setDirectoryBusy: shortcutControls.directoryBusy,
    selectSession: (sessionId, gesture, order, current) => {
      sessionSelection.set(selectSession(sessionSelection.getSnapshot(), sessionId, gesture, order, current))
    },
    clearSessionSelection,
    hooks: { workspaceActionRequest, sectionActionRequest, sessionSelection, contextMenuOpener: ctx.contextMenus.opener,
      directoryFlow: browserFlowSource, headerActionCount, hostInfo,
      workspaceShortcuts: shortcutControls.state, shortcuts: ctx.shortcuts.catalog, recentSessionLimit: config.recentSessionLimit },
  })
  const pickerInjected = (directoryFlow: HostObservable<boolean>) => (): WorkspacePickerInjected => ({
    createWorkspace: input => workspaces.create(input),
    hooks: { directoryFlow },
  })
  // Each registration declares its owned children in the same call; slot
  // injection follows both the owner and declaration HMR lifetimes.
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces',
      children: {
        'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
        'sidebar.workspaces.header.action': { kind: 'list', scope: 'root' },
        'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
        'sidebar.session.row.leading': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
      },
      store: viewStore,
      inject: browserInjected,
      locale: NS,
    },
    WorkspaceBrowser,
  ))
  // The highest order makes search the innermost layer, so it sits directly after New Session.
  const searchActionInjected = (): SessionSearchActionInjected => ({
    requestSearch: shortcutControls.search,
    hooks: { shortcuts: ctx.shortcuts.catalog },
  })
  ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
    name: 'sidebar.session.action', id: 'workspace.search', order: 1000, locale: NS, inject: searchActionInjected,
  }, SessionSearchAction))
  ctx.slots.inject('contextMenu.content', () => ctx.slots.register({
    name: 'contextMenu.content', key: 'session',
    children: { 'sidebar.workspaces.session.menu.item': {
      kind: 'list', scope: 'root', inject: { hooks: { menuOpenState: menuOpenStateFactory, shortcuts: ctx.shortcuts.catalog } },
    } },
  }, SessionMenu))
  registerSessionMenus(ctx, {
    ...pinInjected(), ...archiveInjected(), ...renameInjected(), ...forkInjected(), ...sessionIdInjected(),
    ...moveInjected(), requestSessionDelete, markSession, sessionSelection,
  })
  ctx.slots.inject('sidebar.workspaces.session.row.action', function* () {
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.row.action', id: 'archive', order: 100, locale: NS, inject: archiveInjected }, ArchiveSessionRowButton)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.row.action', id: 'pin', order: 200, locale: NS, inject: pinInjected }, PinSessionRowButton)
  })
  // The surfaces the actions raise live in the frame-wide layer: they must
  // outlive the row menu the action sat in.
  ctx.slots.inject('shell.overlay', function* () {
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-rename', locale: NS, inject: renameDialogInjected,
    }, SessionRenameDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-archive', locale: NS, inject: archiveConfirmInjected,
    }, SessionArchiveConfirmDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-delete', locale: NS, inject: deleteConfirmInjected,
    }, SessionDeleteConfirmDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.row-toast', inject: rowToastInjected,
      children: { 'workspace.toast': { kind: 'keyed', scope: 'root' } },
    }, RowActionToast)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.edit-project', locale: NS, inject: editProjectInjected,
      children: { 'workspace.dialogs.directoryFlow': { kind: 'single', scope: 'root' } },
    }, EditProjectDialog)
  })
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register(
    {
      name: 'conversation.hero.workspace',
      children: { 'conversation.hero.workspace.directoryFlow': { kind: 'single', scope: 'root' } },
      inject: pickerInjected(pickerFlowSource),
      locale: NS,
    },
    WorkspacePicker,
  ))
  // The reusable picker depends on no other declaration, so the definition
  // and its directory-flow hole live for this plugin's lifetime.
  ctx.slots.registerFactory({
    name: 'workspace.picker',
    scope: 'root',
    children: { 'workspace.picker.directoryFlow': { kind: 'single', scope: 'root' } },
    inject: pickerInjected(factoryFlowSource),
    locale: NS,
  }, WorkspacePickerFactory)

  ctx.effect(() => startAutoArchive({
    sessions: sessions.list,
    workspaces: workspaces.list,
    days: config.autoArchiveDays,
    allowed: sessionId => ctx.remoteAccess.source('session', sessionId, 'workspace/archiveSession').getSnapshot(),
    archive: sessionId => uiWorkspace.archiveSession(sessionId),
  }), 'ui-workspace: automatic archive')
  // The row writes this plugin's own settings namespace; compositions without settings forms show no row.
  ctx.inject(['configForms'], (scope) => {
    const form = scope.configForms.get<{ autoArchiveDays: number }>(SETTINGS_NAMESPACE)
    const autoArchiveDays: ObservableSnapshot<number> = {
      getSnapshot: () => config.autoArchiveDays.getSnapshot() ?? 0,
      subscribe: listener => config.autoArchiveDays.subscribe(listener),
    }
    scope.slots.inject('settings.general.item', () => scope.slots.register({
      name: 'settings.general.item', id: 'auto-archive', order: 18, locale: NS,
      inject: (): AutoArchiveRowInjected => ({
        hooks: { autoArchiveDays },
        setAutoArchiveDays: (days) => {
          void form.set('autoArchiveDays', days).catch((error: unknown) => {
            console.warn('automatic archive setting was not saved:', error)
          })
        },
      }),
    }, AutoArchiveRow))
  })
}

/**
 * The activity a Host `workspace/session-active` refusal reported, or nothing
 * for any other failure. The class identity check goes by name: client plugin
 * bundles do not share error-class identity.
 */
function activeSessionRefusal(reason: unknown): readonly SessionActivity[] | undefined {
  if (!(reason instanceof Error) || reason.name !== 'WorkspaceArchiveError') return undefined
  const { rpcError } = reason as WorkspaceArchiveError
  return rpcError.code === 'workspace/session-active' ? rpcError.details.activity : undefined
}
