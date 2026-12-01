/** Context-menu actions for user-created sidebar sections. */
import type { Context } from '@deepseek-ai/cordis'
import type { MenuAction } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SectionActionRequest, WorkspaceViewStoreHandle } from './contract/slots.ts'

type ViewInstance = ReturnType<WorkspaceViewStoreHandle['create']>

/**
 * Register Move to section on Session and Workspace rows, and rename and
 * delete on section headings. A row offers Move to section only where the
 * Peer may reorder it, the same grant that lets the row be dragged onto a section.
 * @param ctx - workspace plugin context owning menus, access, and locale.
 * @param view - the browser's viewing-store instance, which owns sections and their members.
 * @param requestSectionAction - open the section dialog.
 */
export function registerSectionMenus(
  ctx: Context,
  view: ViewInstance,
  requestSectionAction: (request: SectionActionRequest) => void,
): void {
  const t = ctx.locale.bind('workspace')
  const moveActions = (memberKey: string): MenuAction[] => {
    const { customSections = [], sectionMembers = {} } = view.store.getSnapshot()
    const currentId = sectionMembers[memberKey]
    const children: MenuAction[] = customSections
      .filter(section => section.id !== currentId)
      .map(section => ({
        id: `section-${section.id}`, label: section.name,
        run: () => { view.actions.moveToSection(memberKey, section.id) },
      }))
    children.push({
      id: 'new', label: t('section.new'), icon: { key: 'workspace.newSection' }, separatorBefore: children.length > 0,
      run: () => { requestSectionAction({ action: 'create', memberKey }) },
    })
    if (currentId !== undefined) {
      children.push({
        id: 'remove', label: t('section.removeFrom'), separatorBefore: true,
        run: () => { view.actions.moveToSection(memberKey, null) },
      })
    }
    return [{ id: 'move', label: t('section.moveTo'), icon: { key: 'workspace.section' }, children }]
  }
  ctx.effect(() => ctx.contextMenus.register({
    id: 'session.section', target: 'session', order: 350,
    observe: ({ sessionId }) => [view.store, ctx.locale, ctx.remoteAccess.source('session', sessionId, 'workspace/insertSessionBefore')],
    resolve: ({ sessionId }) => ctx.remoteAccess.source('session', sessionId, 'workspace/insertSessionBefore').getSnapshot()
      ? moveActions(`session:${sessionId}`) : [],
  }), 'ui-workspace: session section menu')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace.section', target: 'workspace', order: 250,
    observe: ({ workspaceId }) => [view.store, ctx.locale, ctx.remoteAccess.source('workspace', workspaceId, 'workspace/insertBefore')],
    resolve: ({ workspaceId }) => ctx.remoteAccess.source('workspace', workspaceId, 'workspace/insertBefore').getSnapshot()
      ? moveActions(`workspace:${workspaceId}`) : [],
  }), 'ui-workspace: workspace section menu')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'section.edit', target: 'section', order: 100,
    observe: () => [ctx.locale],
    resolve: ({ sectionId, name }) => [
      {
        id: 'rename', label: t('rename'), icon: { key: 'workspace.rename' },
        run: () => { requestSectionAction({ action: 'rename', sectionId, name }) },
      },
      {
        id: 'delete', label: t('section.delete'), icon: { key: 'workspace.delete' }, danger: true, separatorBefore: true,
        run: () => { requestSectionAction({ action: 'delete', sectionId, name }) },
      },
    ],
  }), 'ui-workspace: section menu')
}
