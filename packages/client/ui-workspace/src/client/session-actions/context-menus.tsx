/** Structured Session actions over the workspace owner's existing callbacks. */
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteEndpoint } from '@deepseek-ai/dsh-api-remote-access/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { MenuAction, MenuContribution, ContextMenuTargetMap } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {
  ArchiveSessionInjected, ForkSessionInjected, MoveSessionInjected, PinSessionInjected, RenameSessionInjected, SessionIdInjected,
} from '../contract/slots.ts'
import { selectionTargets, type SessionSelection } from '../selection.ts'

type Actions = Omit<PinSessionInjected & ArchiveSessionInjected, 'hooks'>
  & ForkSessionInjected & MoveSessionInjected & RenameSessionInjected & SessionIdInjected
  & {
    readonly requestSessionDelete: (sessionId: SessionId) => void
    readonly markSession: (sessionId: SessionId, unread: boolean) => void
    /** Sidebar multi-selection; Archive names the selected count when the row belongs to it. */
    readonly sessionSelection: HostObservable<SessionSelection>
  }

/**
 * Register built-in actions while retaining the legacy Slot for external components.
 * @param ctx - workspace plugin context owning menus, access, membership, and locale.
 * @param actions - shared row and dialog callbacks; execution always uses the captured Session.
 */
export function registerSessionMenus(ctx: Context, actions: Actions): void {
  const t = ctx.locale.bind('workspace')
  const register = (
    id: string,
    order: number,
    endpoints: readonly RemoteEndpoint[],
    resolve: MenuContribution<'session'>['resolve'],
    sources: readonly ObservableSnapshot<unknown>[] = [],
  ): void => {
    ctx.effect(() => ctx.contextMenus.register({
      id: `session.${id}`, target: 'session', order,
      observe: ({ sessionId }) => [
        ctx.workspaces.list, ctx.locale, ...sources,
        ...endpoints.map(action => ctx.remoteAccess.source('session', sessionId, action)),
      ],
      resolve,
    }), `ui-workspace: ${id} menu`)
  }
  const allowed = (target: ContextMenuTargetMap['session'], action: RemoteEndpoint): boolean =>
    ctx.remoteAccess.source('session', target.sessionId, action).getSnapshot()
  const archived = (target: ContextMenuTargetMap['session']): boolean =>
    ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(target.sessionId)
  register('pin', 100, ['workspace/pinSession', 'workspace/unpinSession'], (target) => {
    const pinned = ctx.workspaces.list.getSnapshot().pinnedSessionIds.includes(target.sessionId)
    if (archived(target) || !allowed(target, pinned ? 'workspace/unpinSession' : 'workspace/pinSession')) return []
    return [{
      id: 'pin', label: t(pinned ? 'menu.unpinSession' : 'menu.pinSession'), icon: { key: pinned ? 'workspace.unpin' : 'workspace.pin' },
      run: () => { (pinned ? actions.unpinSession : actions.pinSession)(target.sessionId) },
    }]
  })
  register('rename', 200, ['session/rename'], target => allowed(target, 'session/rename') ? [{
    id: 'rename', label: t('rename'), icon: { key: 'workspace.rename' }, commandId: 'session.rename' as ShortcutCommandId,
    run: () => { actions.requestSessionRename(target.sessionId, target.displayTitle) },
  }] : [])
  register('read-state', 250, ['sessionStatus/mark'], (target) => {
    // Archived rows hide reminders and read as read, so they offer no reading mark.
    if (archived(target) || !allowed(target, 'sessionStatus/mark')) return []
    const status = ctx.uiSession.sessionStatus
    const unread = status.getSnapshot().get(target.sessionId)?.completionUnread === true
    return [{
      id: 'mark', label: t(unread ? 'menu.markRead' : 'menu.markUnread'),
      icon: { key: unread ? 'workspace.markRead' : 'workspace.markUnread' },
      commandId: 'session.toggleRead' as ShortcutCommandId, disabled: !status.readingReady.getSnapshot(),
      run: () => { actions.markSession(target.sessionId, !unread) },
    }]
  }, [ctx.uiSession.sessionStatus, ctx.uiSession.sessionStatus.readingReady])
  register('fork', 300, ['session/fork'], target => allowed(target, 'session/fork') ? [{
    id: 'fork', label: t('menu.fork'), icon: { key: 'workspace.fork' }, commandId: 'session.fork' as ShortcutCommandId,
    run: () => { actions.forkSession(target.sessionId) },
  }] : [])
  register('move', 350, ['session/moveToWorkspace'], (target) => {
    const { items } = ctx.workspaces.list.getSnapshot()
    if (archived(target) || !allowed(target, 'session/moveToWorkspace')) return []
    const others = items.filter(workspace => !workspace.sessionIds.includes(target.sessionId))
    if (others.length === 0) return []
    // A running Session keeps its directory until the turn ends; the disabled label says why.
    const running = ctx.uiSession.sessionStatus.getSnapshot().get(target.sessionId)?.running === true
    return [{
      id: 'move', label: t(running ? 'menu.moveSession.running' : 'menu.moveSession'), icon: { key: 'workspace.move' },
      ...running
        ? { disabled: true }
        : {
          children: others.map(workspace => ({
            id: workspace.workspaceId, label: workspace.title,
            run: () => { actions.moveSession(target.sessionId, workspace.workspaceId) },
          })),
        },
    }]
  }, [ctx.uiSession.sessionStatus])
  const copyId = (sessionId: SessionId, separatorBefore: boolean): MenuAction => ({
    id: 'copy', label: t('menu.sessionId'), icon: { key: 'workspace.copy' }, separatorBefore,
    run: () => actions.copySessionId(sessionId),
  })
  register('id', 450, [], target => [copyId(target.sessionId, true)])
  // The Session header shares the same copy entry, without the separator a row's archive follows.
  ctx.effect(() => ctx.contextMenus.register({
    id: 'session.id', target: 'sessionHeader', order: 200, observe: () => [ctx.locale],
    resolve: ({ sessionId }) => [copyId(sessionId, false)],
  }), 'ui-workspace: header id menu')
  const { copyThreadLink } = actions
  if (copyThreadLink !== undefined) {
    register('link', 460, [], target => [{
      id: 'copy', label: t('menu.copyLink'), icon: { key: 'workspace.link' }, commandId: 'session.copyLink' as ShortcutCommandId,
      run: () => copyThreadLink(target.sessionId),
    }])
  }
  register('archive', 600, ['workspace/archiveSession', 'workspace/unarchiveSession'], (target) => {
    const restoring = archived(target)
    if (!allowed(target, restoring ? 'workspace/unarchiveSession' : 'workspace/archiveSession')) return []
    const n = selectionTargets(
      actions.sessionSelection.getSnapshot(), target.sessionId, ctx.workspaces.list.getSnapshot().archivedSessionIds,
    ).length
    let label: string
    if (n > 1) label = t(restoring ? 'menu.unarchiveSelected' : 'menu.archiveSelected', { n })
    else label = t(restoring ? 'menu.unarchiveSession' : 'menu.archiveSession')
    return [{
      id: 'archive', label,
      icon: { key: restoring ? 'workspace.unarchive' : 'workspace.archive' }, separatorBefore: true, afterContent: true,
      ...restoring ? {} : { commandId: 'session.archive' as ShortcutCommandId },
      run: () => { (restoring ? actions.unarchiveSession : actions.archiveSession)(target.sessionId) },
    }]
  }, [actions.sessionSelection])
  // Delete follows Archive in the footer band of the row menu and the
  // Archived-only menu alike, and covers the same selection Archive does.
  register('delete', 700, ['session/deleteSession'], (target) => {
    if (!allowed(target, 'session/deleteSession')) return []
    const n = selectionTargets(
      actions.sessionSelection.getSnapshot(), target.sessionId, ctx.workspaces.list.getSnapshot().archivedSessionIds,
    ).length
    return [{
      id: 'delete',
      label: n > 1 ? t('menu.deleteSelected', { n }) : t('menu.deleteSession'),
      icon: { key: 'workspace.delete' }, separatorBefore: true, afterContent: true,
      run: () => { actions.requestSessionDelete(target.sessionId) },
    }]
  }, [actions.sessionSelection])
}
