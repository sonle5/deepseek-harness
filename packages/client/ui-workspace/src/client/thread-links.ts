/** Desktop thread links: the Copy link Session action and opening a Session a link names. */
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DesktopThreadLinks } from '../types.ts'
import type { RowToast } from './contract/slots.ts'

/**
 * Read the Desktop thread-link bridge of this document.
 * @param source - global object of the document.
 * @returns the bridge, or undefined outside the Desktop application.
 */
export function desktopThreadLinks(source: object = globalThis): DesktopThreadLinks | undefined {
  return (source as { dshDesktop?: { threadLinks?: DesktopThreadLinks } }).dshDesktop?.threadLinks
}

/**
 * Register the unbound application command that copies the link of the Session in the main view.
 * @param ctx - plugin context with the shortcut and locale services.
 * @param sessions - Session list whose main-view row is the command target.
 * @param copy - copies one Session's link and reports the result.
 */
export function registerCopyThreadLinkCommand(
  ctx: Context,
  sessions: Pick<ISessions, 'list'>,
  copy: (sessionId: SessionId) => Promise<void>,
): void {
  const t = ctx.locale.bind('workspace')
  ctx.effect(() => ctx.shortcuts.register({
    id: 'session.copyLink' as ShortcutCommandId,
    label: () => t('shortcut.copyLink'),
    aliases: ['copy link', 'copy deeplink', 'share link', 'thread link'],
    defaults: {},
    regions: ['page', 'editable'],
    modals: ['sidebar'],
    resolve: () => {
      const target = Object.values(sessions.list.getSnapshot().byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
      return target === undefined || target.blank
        ? { status: 'blocked', reason: t('shortcut.noSession') }
        : { status: 'handled', run: () => { void copy(target.id) } }
    },
  }), 'ui-workspace: session.copyLink')
}

/**
 * Open each Session a thread link names once the Session and Workspace lists have loaded.
 * A link to an unknown or archived Session raises a notice instead of navigating.
 * @param ctx - plugin context; delivery stops with its fiber.
 * @param links - Desktop bridge that delivers opened links.
 * @param sessions - Session list the link is checked against.
 * @param workspaces - Workspace list that records archived Sessions.
 * @param open - shows a Session in the main view.
 * @param notify - raises a Workspace notice.
 */
export function openThreadLinks(
  ctx: Context,
  links: DesktopThreadLinks,
  sessions: Pick<ISessions, 'list'>,
  workspaces: Pick<IWorkspaces, 'list'>,
  open: (sessionId: SessionId) => void,
  notify: (toast: RowToast) => void,
): void {
  let pending: string | undefined
  const ready = (): boolean => sessions.list.getSnapshot().phase === 'ready' && workspaces.list.getSnapshot().phase === 'ready'
  const settle = (): void => {
    if (pending === undefined || !ready()) return
    const requested = pending
    pending = undefined
    const known = sessions.list.getSnapshot().ids.find(id => id === requested)
    if (known === undefined) notify({ kind: 'threadLinkNotFound' })
    else if (workspaces.list.getSnapshot().archivedSessionIds.includes(known)) notify({ kind: 'archivedNotOpenable' })
    else open(known)
  }
  ctx.effect(() => sessions.list.subscribe(settle), 'ui-workspace: thread links wait for Sessions')
  ctx.effect(() => workspaces.list.subscribe(settle), 'ui-workspace: thread links wait for Workspaces')
  ctx.effect(() => links.subscribe((sessionId) => {
    pending = sessionId
    settle()
  }), 'ui-workspace: Desktop thread links')
}
