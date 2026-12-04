/** Command palette: one searchable combobox over registered commands and recent Sessions. */
import { useEffect, useId, useMemo, useRef, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import clsx from 'clsx'
import { IconSearchOutlineRegular, MenuGroup, MenuSurface, Modal, ShortcutKeys } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot, PropsStore } from '@deepseek-ai/dsh-client-store'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { createPaletteStore } from './palette-store.ts'
import { coreActionOrder } from './Reference.tsx'
import css from './Palette.module.css'

/** Command catalog and actions delivered through the overlay registration. */
export interface PaletteInjected {
  /** Run a command against the focus and modal state left after the palette closes. */
  invoke(id: ShortcutCommandId): void
  /** Show a Session's conversation. */
  openSession(id: SessionId): void
  hooks: { catalog: ObservableSnapshot<readonly ShortcutCatalogEntry[]> }
}
type Props = PropsRuntime<'shell.overlay'> & PropsStore<ReturnType<typeof createPaletteStore>>
  & PropsLocale<'shortcuts'> & InjectFace<PaletteInjected>
type Row = { kind: 'command'; id: string; entry: ShortcutCatalogEntry }
  | { kind: 'session'; id: string; session: SessionSummary; workspace: string }

/** Session rows shown in one group; the full list stays in the sidebar. */
const SESSION_ROWS = 8

/**
 * Render the command palette while open; its Session and catalog subscriptions exist only while it is shown.
 * @param props - palette store, catalog hook, Session and Workspace seats, localized copy, and actions.
 * @returns the palette dialog, or null while closed.
 */
export function CommandPalette(props: Props) {
  const open = props.useStore(state => state.open)
  return open ? <PaletteDialog {...props} /> : null
}

function PaletteDialog({ useStore, actions, useCatalog, useSessions, useWorkspaces, invoke, openSession, t }: Props) {
  const query = useStore(state => state.query)
  const active = useStore(state => state.active)
  const catalog = useCatalog(rows => rows)
  const list = useSessions(state => state)
  const workspaces = useWorkspaces(state => state.items)
  const archived = useWorkspaces(state => state.archivedSessionIds)
  const listbox = useRef<HTMLDivElement>(null)
  const baseId = useId()
  const commandIndex = useMemo(() => new TextSearchIndex(
    catalog.filter(entry => entry.id !== 'commandPalette.open').sort((left, right) =>
      (coreActionOrder.get(left.id) ?? coreActionOrder.size) - (coreActionOrder.get(right.id) ?? coreActionOrder.size)
      || Number(left.id > right.id) - Number(left.id < right.id)),
    entry => ({ fuzzy: [entry.label, ...entry.aliases] }),
  ), [catalog])
  const sessionIndex = useMemo(() => {
    const hidden = new Set(archived)
    const workspaceOf = new Map<SessionId, string>()
    for (const workspace of workspaces) {
      for (const id of workspace.sessionIds) if (!workspaceOf.has(id)) workspaceOf.set(id, workspace.title)
    }
    const sessions = list.ids.flatMap((id) => {
      const session = list.byId[id]
      return session === undefined || session.blank || session.origin === 'subagent' || hidden.has(id) ? [] : [{
        session, workspace: workspaceOf.get(id) ?? '',
      }]
    }).sort((left, right) => right.session.updatedAt - left.session.updatedAt
      || Number(left.session.id > right.session.id) - Number(left.session.id < right.session.id))
    return new TextSearchIndex(sessions, row => ({ fuzzy: [row.session.title ?? '', row.workspace], substring: [row.session.id] }))
  }, [list, workspaces, archived])
  const commands: Row[] = commandIndex.search(query).map(entry => ({ kind: 'command', id: `command:${entry.id}`, entry }))
  const sessions: Row[] = sessionIndex.search(query).slice(0, SESSION_ROWS)
    .map(row => ({ kind: 'session', id: `session:${row.session.id}`, ...row }))
  // A blank query leads with recent Sessions; typed text gives commands the first Enter.
  const groups = query.trim() === ''
    ? [{ label: t('palette-recent'), rows: sessions }, { label: t('palette-commands'), rows: commands }]
    : [{ label: t('palette-commands'), rows: commands }, { label: t('palette-sessions'), rows: sessions }]
  const rows = groups.flatMap(group => group.rows)
  const current = rows.length === 0 ? -1 : Math.min(active, rows.length - 1)
  const optionId = (index: number) => `${baseId}-option-${index}`

  // The input keeps focus while arrows move the highlight, so the browser never scrolls it into view.
  useEffect(() => {
    listbox.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, query])

  const select = (row: Row): void => {
    // Close first: the command resolves against the focus and modal the palette restores.
    flushSync(() => { actions.close() })
    if (row.kind === 'command') invoke(row.entry.id)
    else openSession(row.session.id)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const row = rows[current]
    if (event.nativeEvent.isComposing || row === undefined) return
    const move = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: rows.length - 1 }[event.key]
    if (move !== undefined) {
      event.preventDefault()
      actions.highlight((move + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      select(row)
    }
  }

  let index = 0
  return <Modal open onClose={actions.close} title={t('palette-title')} headless shortcutModal="command-palette"
    className={css.dialog as string}>
    <MenuSurface className={css.surface}>
      <div className={css.searchRow}>
        <IconSearchOutlineRegular size={14} className={css.searchIcon} aria-hidden="true" />
        <input data-modal-autofocus className={css.search} type="text" role="combobox" aria-expanded="true"
          aria-autocomplete="list" aria-controls={`${baseId}-listbox`} aria-label={t('palette-search')}
          aria-activedescendant={current < 0 ? undefined : optionId(current)} placeholder={t('palette-search')}
          autoComplete="off" spellCheck={false} value={query}
          onChange={(event) => { actions.search(event.currentTarget.value) }} onKeyDown={onKeyDown} />
      </div>
      <div ref={listbox} id={`${baseId}-listbox`} role="listbox" aria-label={t('palette-title')} className={css.list}>
        {groups.map(group => group.rows.length === 0 ? null : <MenuGroup key={group.label} label={group.label}>
          {group.rows.map((row) => {
            const position = index++
            return <div key={row.id} id={optionId(position)} role="option" aria-selected={position === current}
              aria-keyshortcuts={row.kind === 'command' ? row.entry.aria : undefined}
              className={clsx(css.option, position === current && css.active)}
              onMouseDown={(event) => { event.preventDefault() }}
              onMouseMove={() => { if (position !== current) actions.highlight(position) }}
              onClick={() => { select(row) }}>
              <span className={css.label}>{row.kind === 'command' ? row.entry.label : row.session.title?.trim() || t('palette-untitled')}</span>
              {row.kind === 'command'
                ? row.entry.keys.length > 0 && <ShortcutKeys keys={row.entry.keys} className={css.keys} />
                : row.workspace !== '' && <span className={css.detail}>{row.workspace}</span>}
            </div>
          })}
        </MenuGroup>)}
      </div>
      {rows.length === 0 && <p className={css.empty} role="status">{t('palette-empty')}</p>}
    </MenuSurface>
  </Modal>
}
