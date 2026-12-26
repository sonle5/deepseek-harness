/**
 * User-created sidebar sections: the section block that leads the Session
 * list, and the create, rename, and delete dialog. Sections are browser-local
 * view state; the owning list decides which rows a block contains and what a
 * drop onto it moves.
 */
import { type ReactNode, useCallback, useId, useRef, useState } from 'react'
import clsx from 'clsx'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SectionActionRequest, WorkspaceBrowserProps } from '../contract/slots.ts'
import css from './WorkspaceBrowser.module.css'

/** One custom section with its members resolved against the current lists. */
export interface SectionView {
  id: string
  name: string
  /** Member Sessions with a known summary, in the selected time order. */
  sessionIds: readonly SessionId[]
  /** Member Workspace ids; the tree view renders them inside the section. */
  workspaceIds: readonly string[]
}

/** Drop wiring the owning list supplies while one of its rows is dragged. */
export interface SectionDropProps {
  /** A Session or Workspace drag that this section can accept is in flight. */
  active: boolean
  /** The pointer is over this section. */
  over: boolean
  hover: () => void
  leave: () => void
  drop: () => void
}

/**
 * One section block: a heading with the section menu, then the rows the owner
 * renders, or a hint while it has none. The whole block accepts a dragged row
 * that no row inside it handles.
 * @param props.section - the section to render.
 * @param props.empty - whether the section shows no rows in the current view.
 * @param props.drop - drag acceptance supplied by the owning list.
 * @param props.children - the rows inside the section.
 * @param props.t - the browser root's locale seat.
 * @returns the section block.
 */
export function CustomSectionBlock({
  section, empty, drop, children, t, renderFactorySlot, useContextMenu, useContextMenuOpener,
}: {
  section: Pick<SectionView, 'id' | 'name'>
  empty: boolean
  drop: SectionDropProps
  children: ReactNode
} & Pick<WorkspaceBrowserProps, 't' | 'renderFactorySlot' | 'useContextMenu' | 'useContextMenuOpener'>) {
  const { getTriggerProps } = useContextMenu()
  const target = { kind: 'section' as const, value: { sectionId: section.id, name: section.name } }
  // The heading gesture and its button share one opener id.
  const menuOpener = useId()
  const menuOpen = useContextMenuOpener(opener => opener === menuOpener)
  return (
    <div
      className={clsx(css.customSection, drop.over && css.customSectionDropTarget)}
      // Rows that accept the drag themselves mark the event handled first.
      onDragOver={drop.active
        ? (e) => {
          if (e.defaultPrevented) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          drop.hover()
        }
        : undefined}
      onDragLeave={drop.active
        ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drop.leave() }
        : undefined}
      onDrop={drop.active
        ? (e) => {
          if (e.defaultPrevented) return
          e.preventDefault()
          drop.drop()
        }
        : undefined}
    >
      <div
        className={clsx(css.customSectionHeading, menuOpen && css.customSectionMenuOpen)}
        data-row-key={`section:${section.id}`}
        role="treeitem"
        {...getTriggerProps(target, undefined, menuOpener)}
      >
        <span className={css.sectionLabel}>{section.name}</span>
        <span className={css.customSectionActions}>
          {renderFactorySlot('contextMenu.button', {
            target,
            label: t('actions.section.aria', { name: section.name }),
            size: 'row',
            opener: menuOpener,
          })}
        </span>
      </div>
      {empty
        ? <div className={css.customSectionEmpty} data-row-key={`section-empty:${section.id}`}>{t('section.empty')}</div>
        : <div role="group">{children}</div>}
    </div>
  )
}

/** Confirmation dialog for deleting one custom section, bound to its section id. */
function DeleteSectionDialog({ sectionId, name, deleteSection, settle, t }: {
  readonly sectionId: string
  readonly name: string
  readonly deleteSection: (sectionId: string) => void
  readonly settle: () => void
  readonly t: WorkspaceBrowserProps['t']
}) {
  const confirmDelete = useCallback((): void => { deleteSection(sectionId); settle() }, [deleteSection, sectionId, settle])
  return (
    <Modal
      open
      onClose={settle}
      closeLabel={t('close')}
      title={t('section.delete')}
      description={t('section.delete.desc', { name })}
      footer={(
        <>
          <Button variant="secondary" onClick={settle}>{t('cancel')}</Button>
          <Button variant="outline" className={css.deleteAction} onClick={confirmDelete}>
            {t('section.delete')}
          </Button>
        </>
      )}
    />
  )
}

/**
 * The create, rename, or delete dialog for one section request.
 * @param props.request - the pending request.
 * @param props.createSection - create a section, moving the request's member into it.
 * @param props.renameSection - rename an existing section.
 * @param props.deleteSection - delete a section; its members return to their default place.
 * @param props.settle - dismiss the request.
 * @param props.t - the browser root's locale seat.
 * @returns the dialog for the request.
 */
export function SectionDialog({ request, createSection, renameSection, deleteSection, settle, t }: {
  request: SectionActionRequest
  createSection: (name: string, memberKey?: string) => void
  renameSection: (sectionId: string, name: string) => void
  deleteSection: (sectionId: string) => void
  settle: () => void
  t: WorkspaceBrowserProps['t']
}) {
  const [draft, setDraft] = useState(request.action === 'rename' ? request.name : '')
  const composing = useRef(false)
  const name = draft.trim()
  const confirm = useCallback((): void => {
    if (name === '') return
    if (request.action === 'create') createSection(name, request.memberKey)
    else renameSection(request.sectionId, name)
    settle()
  }, [createSection, name, renameSection, request, settle])
  if (request.action === 'delete') {
    return <DeleteSectionDialog sectionId={request.sectionId} name={request.name} deleteSection={deleteSection}
      settle={settle} t={t} />
  }
  return (
    <Modal
      open
      onClose={settle}
      closeLabel={t('close')}
      title={t(request.action === 'create' ? 'section.create' : 'section.rename')}
      footer={(
        <>
          <Button variant="secondary" onClick={settle}>{t('cancel')}</Button>
          <Button variant="primary" disabled={name === ''} onClick={confirm}>
            {t(request.action === 'create' ? 'section.create.confirm' : 'rename')}
          </Button>
        </>
      )}
    >
      <input
        className={css.renameInput}
        value={draft}
        aria-label={t('field.sectionName')}
        data-modal-autofocus
        onFocus={(e) => { e.target.select() }}
        onChange={(e) => { setDraft(e.target.value) }}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !composing.current) {
            e.preventDefault()
            confirm()
          }
        }}
      />
    </Modal>
  )
}
