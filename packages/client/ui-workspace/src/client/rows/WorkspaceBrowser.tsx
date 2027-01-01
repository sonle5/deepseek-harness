/**
 * Renders workspace browsing and search in the sidebar. Rail actions request expansion from the shell. The
 * shared picker owns the add flow and errors, and Session row actions come from registered contributions.
 * @see [Header actions](../../../README.md#header-actions)
 */
import {
  type ComponentProps, type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState,
} from 'react'
import clsx from 'clsx'
import { WorkspaceDialogs } from './WorkspaceDialogs.tsx'
import {
  AnimatedRows, HoverCardGroup, IconArchiveCheckOutlineRegular, IconArchiveOffOutlineRegular, IconArchiveOutlineRegular,
  IconChevronsUpDownOutlineRegular, IconClockOutlineRegular, IconCloseFillRegular, IconNewChatOutlineRegular,
  IconFlatListOutlineRegular, IconFolderCloseRegular, IconPlusOutlineRegular, IconProjectAddOutlineRegular,
  IconQueueOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular, IconTriangleRightFillRegular,
  IconWorkspaceTreeOutlineRegular, Menu, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  SessionListState, SessionSearchResultItem,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DirectoryFlowOwnerProps, WorkspaceBrowserProps } from '../contract/slots.ts'
import { CustomSectionBlock, SectionDialog, type SectionDropProps, type SectionView } from './CustomSections.tsx'
import type { ArchivedFilter, GroupNode, SessionNode, SessionOrderBy, SessionRowState } from '../tree.ts'
import {
  currentRowSessionId, deriveFlat, deriveGroups, derivePinned, deriveRecents, deriveSearchResults, orderByCreation, orderByRecency,
  orderPinned, pinnedSectionIds, sessionSearchIndex, owningGroupKey, owningParentFolder, pinCurrentBlank, reconcileManualOrder,
  sessionMemberIds, UNGROUPED_KEY,
} from '../tree.ts'
import { ProjectRowItem, RecentSessionItem, SearchResultItem, SessionNodeItem, type RowDragProps } from './Rows.tsx'
import type { SessionSelectGesture } from '../selection.ts'
import { FLAT_SESSION_ORDER_KEY, type CustomSection, type SessionGroupBy } from '../stores.ts'
import { WorkspacePickFlow, type WorkspacePickFlowHandle } from '../WorkspacePicker.tsx'
import css from './WorkspaceBrowser.module.css'

/**
 * Column slide length (--ds-transition-duration-slow): rail-search focus waits it out —
 * focus() forces a synchronous layout and would jank the slide.
 */
const EXPAND_SLIDE_MS = 300
/** Pause between the latest keystroke and a Host content-search request. */
const SEARCH_DEBOUNCE_MS = 250
/** `session.search` wire bound, measured in JavaScript UTF-16 code units. */
const SEARCH_QUERY_MAX_CODE_UNITS = 500
/** Non-blank Session rows visible per Workspace while no Session raises its watermark. */
const SESSION_WATERMARK_BASE = 5
/** Highest watermark that attention-bearing Sessions raise automatically; Show more and search reveals may exceed it. */
const SESSION_WATERMARK_AUTO_MAX = 50
/** Stable empty pin list for view blobs without the field. */
const EMPTY_IDS: readonly string[] = []

/** Show the blank row plus the first `watermark` non-blank rows, in list order. */
function watermarkRows(sessions: readonly SessionNode[], watermark: number): {
  rows: readonly SessionNode[]
  hiddenCount: number
} {
  let count = 0
  const rows = sessions.filter((session) => {
    if (session.blank) return true
    count += 1
    return count <= watermark
  })
  return { rows, hiddenCount: sessions.length - rows.length }
}

/**
 * Smallest watermark that covers every non-blank row within the automatic maximum that is running, has a running
 * child, awaits the user, carries an unread completion, or is current, and the reveal target at any position.
 */
function requiredWatermark(
  sessions: readonly SessionNode[],
  current: SessionId | undefined,
  revealSessionId: SessionId | undefined,
): number {
  let index = 0
  let required = 0
  for (const session of sessions) {
    if (session.blank) continue
    index += 1
    const attention = index <= SESSION_WATERMARK_AUTO_MAX && (
      session.running || session.runningSubagentCount > 0 || session.pendingInteraction !== undefined
      || session.completed || session.id === current
    )
    if (attention || session.id === revealSessionId) required = index
  }
  return required
}

/** Raise each listed group's watermark to its requirement; returns `marks` itself when nothing rises. */
function raiseWatermarks(
  marks: Readonly<Record<string, number>>,
  required: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> {
  let raised = marks
  for (const [key, watermark] of required) {
    if (watermark > (raised[key] ?? SESSION_WATERMARK_BASE)) raised = { ...raised, [key]: watermark }
  }
  return raised
}

/** Keep controlled input and RPC payload inside the session.search wire contract. */
function sanitizeSearchQuery(value: string): string {
  const withoutNul = value.replaceAll('\0', '')
  if (withoutNul.length <= SEARCH_QUERY_MAX_CODE_UNITS) return withoutNul
  let end = SEARCH_QUERY_MAX_CODE_UNITS
  const last = withoutNul.charCodeAt(end - 1)
  const next = withoutNul.charCodeAt(end)
  if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--
  return withoutNul.slice(0, end)
}

/**
 * Accept the native drag at document level while a row drag is active: row
 * hover still owns the insertion marker, and releasing outside the list must
 * not be rendered as a rejected drop before dragend commits that last marker.
 */
function useNativeDragAcceptance(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const acceptDrag = (event: DragEvent): void => {
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    }
    const acceptDrop = (event: DragEvent): void => { event.preventDefault() }
    document.addEventListener('dragover', acceptDrag)
    document.addEventListener('drop', acceptDrop)
    return () => {
      document.removeEventListener('dragover', acceptDrag)
      document.removeEventListener('drop', acceptDrop)
    }
  }, [active])
}

/** Grouping, ordering, and archived-filter menu; own open state so it resets with the wide chrome. */
function ViewOptionsMenu({ groupBy, orderBy, archivedFilter, onGroupPick, onOrderPick, onArchivedFilterPick, onNewSection, t }: {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  onGroupPick: (mode: SessionGroupBy) => void
  onOrderPick: (mode: SessionOrderBy) => void
  onArchivedFilterPick: (filter: ArchivedFilter) => void
  onNewSection: () => void
  t: WorkspaceBrowserProps['t']
}) {
  const [open, setOpen] = useState(false)
  const closeOptions = useCallback((): void => { setOpen(false) }, [])
  const selectOption = useCallback((id: string): void => {
    if (id === 'workspace' || id === 'workspace-tree' || id === 'flat') onGroupPick(id)
    else if (id === 'created' || id === 'manual' || id === 'updated') onOrderPick(id)
    else if (id === 'hide-archived') onArchivedFilterPick('default')
    else if (id === 'show-archived') onArchivedFilterPick('show')
    else if (id === 'only-archived') onArchivedFilterPick('only')
    else if (id === 'new-section') onNewSection()
    setOpen(false)
  }, [onArchivedFilterPick, onGroupPick, onNewSection, onOrderPick])
  return (
    <Menu
      open={open}
      onClose={closeOptions}
      items={[
        { type: 'label' as const, id: 'group-by', text: t('groupBy.label') },
        { id: 'workspace', label: t('groupBy.workspace'), icon: <IconFolderCloseRegular /> },
        { id: 'workspace-tree', label: t('groupBy.workspaceTree'), icon: <IconWorkspaceTreeOutlineRegular /> },
        { id: 'flat', label: t('groupBy.flat'), icon: <IconFlatListOutlineRegular /> },
        { type: 'separator' as const, id: 'order-by-separator' },
        { type: 'label' as const, id: 'order-by', text: t('orderBy.label') },
        { id: 'created', label: t('orderBy.created'), icon: <IconNewChatOutlineRegular /> },
        { id: 'manual', label: t('orderBy.manual'), icon: <IconChevronsUpDownOutlineRegular /> },
        { id: 'updated', label: t('orderBy.updated'), icon: <IconClockOutlineRegular /> },
        { type: 'separator' as const, id: 'archived-filter-separator' },
        { type: 'label' as const, id: 'filter-by', text: t('filterBy.label') },
        { id: 'hide-archived', label: t('viewOptions.hideArchived'), icon: <IconArchiveOffOutlineRegular /> },
        { id: 'show-archived', label: t('viewOptions.showArchived'), icon: <IconQueueOutlineRegular /> },
        { id: 'only-archived', label: t('viewOptions.onlyArchived'), icon: <IconArchiveCheckOutlineRegular /> },
        { type: 'separator' as const, id: 'section-separator' },
        { id: 'new-section', label: t('section.new'), icon: <IconPlusOutlineRegular /> },
      ]}
      selectedIds={[
        groupBy,
        orderBy,
        { default: 'hide-archived', show: 'show-archived', only: 'only-archived' }[archivedFilter],
      ]}
      onSelect={selectOption}
      align="end"
      dense
      listClassName={css.viewOptionsMenu}
      // Portal: the section header clips overflow, so an in-place list would
      // be cut off at the header's bounds.
      portal
      anchor={(
        <Tooltip label={t('viewOptions.label')} side="bottom" delayMs={500} portal>
          <button
            type="button"
            className={clsx(css.iconButton, css.wide)}
            aria-label={t('viewOptions.label')}
            onClick={() => { setOpen(v => !v) }}
          >
            <IconSlidersTwoOutlineRegular />
          </button>
        </Tooltip>
      )}
    />
  )
}

/** Drag account of the Pinned section, whose order the view store keeps apart from the Session order accounts. */
const PINNED_ACCOUNT_KEY = '__pinned__'

/** In-flight root-row drag: source identity plus the current insert marker. */
interface DragState {
  /** Workspace id, {@link UNGROUPED_KEY}, {@link FLAT_SESSION_ORDER_KEY}, or {@link PINNED_ACCOUNT_KEY}. */
  accountKey: string
  sessionId: SessionNode['id']
  /** Row the marker sits on and which half (insert above/below it). */
  over: { id: SessionNode['id']; half: 'before' | 'after' } | null
  /** The Session is idle and movable, so the headers of other Workspaces accept it. */
  movable?: boolean
  /** Workspace header under the pointer that the Session would move into; excludes `over`. */
  into?: WorkspaceId | undefined
}

/** Apply a visible drop to the complete account without removing hidden members. */
function sessionDragOrder(
  order: readonly SessionId[],
  rows: readonly SessionNode[],
  drag: DragState,
  over: NonNullable<DragState['over']>,
): SessionId[] | undefined {
  const source = rows.find(row => row.id === drag.sessionId)
  const target = rows.find(row => row.id === over.id)
  if (source === undefined || target === undefined || source.blank
    || source.id === target.id || !order.includes(source.id)) return
  const sourceIndex = rows.findIndex(row => row.id === source.id)
  const withoutSource = rows.filter(row => row.id !== source.id)
  const insertAt = withoutSource.findIndex(row => row.id === target.id) + (over.half === 'after' ? 1 : 0)
  if (insertAt === sourceIndex) return
  const next = order.filter(id => id !== source.id)
  const targetIndex = next.indexOf(target.id)
  if (targetIndex === -1) return
  next.splice(targetIndex + (over.half === 'after' ? 1 : 0), 0, source.id)
  return pinCurrentBlank(next, rows.find(row => row.blank)?.id)
}

/** Fallbacks for view blobs written before custom sections existed. */
const NO_SECTIONS: readonly CustomSection[] = []
const NO_SECTION_MEMBERS: Readonly<Record<string, string>> = {}

/**
 * Drop wiring of one custom section for the row being dragged.
 * @param sectionId - the section receiving the drop.
 * @param memberKey - the dragged row's member key, or undefined while nothing movable is dragged.
 * @param overId - the section currently under the pointer.
 * @param setOverId - record the section under the pointer.
 * @param clearMarkers - drop the list's insert markers while a section is hovered.
 * @param move - move the dragged row into the section after the list discards its own drop.
 * @returns the section's drop props.
 */
function sectionDropProps(
  sectionId: string,
  memberKey: string | undefined,
  overId: string | null,
  setOverId: (id: string | null) => void,
  clearMarkers: () => void,
  move: (memberKey: string) => void,
): SectionDropProps {
  return {
    active: memberKey !== undefined,
    over: memberKey !== undefined && overId === sectionId,
    hover: () => {
      if (overId !== sectionId) setOverId(sectionId)
      clearMarkers()
    },
    leave: () => { setOverId(null) },
    drop: () => {
      setOverId(null)
      /* v8 ignore next -- narrowing guard: the block registers drop handlers only while `active`. */
      if (memberKey !== undefined) move(memberKey)
    },
  }
}

/** Section-row props shared with the owning list's own Session rows. */
type SectionRowProps = Pick<
  Parameters<typeof SessionNodeItem>[0],
  | 'currentId' | 'now' | 'onOpen' | 'onRenameRequest' | 'renderSlot' | 'renderFactorySlot' | 'useContextMenu'
  | 'useContextMenuOpener' | 'home' | 'useSessionAccess' | 'onSelect' | 't'
>

/**
 * Render the custom sections that lead a list, appending their row keys in DOM order.
 * @param options - sections with their derived rows, drag state, and the list's row props.
 * @returns one block per section.
 */
function renderSections({
  sections, sectionRows, rowKeys, workspaceRows, memberKey, sectionOver, setSectionOver, clearMarkers, move,
  startDrag, endDrag, rowProps, revealSessionId, revealSession, selectedSessionIds,
}: {
  sections: readonly SectionView[]
  /** Visible Session rows of each section, index-aligned with `sections`. */
  sectionRows: readonly (readonly SessionNode[])[]
  rowKeys: string[]
  /** Rendered Workspace groups inside one section; they push their own row keys. */
  workspaceRows: (sectionId: string) => ReactNode[]
  /** Member key of the row being dragged, or undefined while none is. */
  memberKey: string | undefined
  sectionOver: string | null
  setSectionOver: (sectionId: string | null) => void
  clearMarkers: () => void
  move: (memberKey: string, sectionId: string) => void
  startDrag: (sectionId: string, node: SessionNode) => void
  endDrag: () => void
  rowProps: SectionRowProps
  revealSessionId: SessionId | undefined
  /** Acknowledge the revealed row through the owning list's stable callback. */
  revealSession: (node: SessionNode) => void
  /** Session rows in the multi-selection. */
  selectedSessionIds: ReadonlySet<SessionId>
}): ReactNode[] {
  return sections.map((section, index) => {
    rowKeys.push(`section:${section.id}`)
    const groups = workspaceRows(section.id)
    /* v8 ignore next -- sectionRows is derived from the same sections array. */
    const sessions = sectionRows[index] ?? []
    for (const node of sessions) rowKeys.push(`session:${node.id}`)
    const empty = groups.length === 0 && sessions.length === 0
    if (empty) rowKeys.push(`section-empty:${section.id}`)
    const drop = sectionDropProps(section.id, memberKey, sectionOver, setSectionOver, clearMarkers, (key) => {
      move(key, section.id)
    })
    return (
      <CustomSectionBlock key={section.id} section={section} empty={empty} drop={drop} t={rowProps.t}
        renderFactorySlot={rowProps.renderFactorySlot} useContextMenu={rowProps.useContextMenu}
        useContextMenuOpener={rowProps.useContextMenuOpener}>
        {groups}
        {sessions.map(node => (
          <SessionNodeItem
            key={node.id}
            node={node}
            {...rowProps}
            onReveal={node.id === revealSessionId ? revealSession : undefined}
            multiSelected={selectedSessionIds.has(node.id)}
            onSelect={node.blank ? undefined : rowProps.onSelect}
            drag={{
              start: () => {
                setSectionOver(null)
                startDrag(section.id, node)
              },
              // Rows inside a section keep its time order, so they take no insert marker.
              active: false,
              marker: null,
              /* v8 ignore next 2 -- inactive rows never receive hover or drop. */
              hover: () => {},
              drop: () => {},
              end: endDrag,
            }}
          />
        ))}
      </CustomSectionBlock>
    )
  })
}

/** The Session row shown in the main view, unless a main panel covers it. */
function mainViewSessionId(list: SessionListState, panelActive: boolean): SessionId | undefined {
  return panelActive ? undefined : currentRowSessionId(list)
}

/** Drag state of one top-level Session list and the drag props of its own rows. */
interface ListRowDrag {
  drag: DragState | null
  setDrag: (drag: DragState | null) => void
  /** Set once the in-flight drag has been committed or handed to another drop target. */
  dropCommitted: { current: boolean }
  rowDrag: (node: SessionNode) => RowDragProps
}

/**
 * Drag state of one top-level Session list: its rows reorder only among
 * themselves and the drop commits once, on drop or on an unclaimed drag end.
 * @param accountKey - order account the list's rows belong to.
 * @param order - the account's complete saved order.
 * @param rows - the visible rows in display order.
 * @param saveOrder - persist the reordered account.
 * @param onStart - also run when one of the list's rows starts a drag.
 * @returns the drag state, shared with other drag sources of the same list, and row drag props.
 */
function useListRowDrag(
  accountKey: string,
  order: readonly SessionId[],
  rows: readonly SessionNode[],
  saveOrder: (order: readonly SessionId[]) => void,
  onStart?: () => void,
): ListRowDrag {
  const [drag, setDrag] = useState<DragState | null>(null)
  const dropCommitted = useRef(false)
  useNativeDragAcceptance(drag !== null)
  const commitDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (dropCommitted.current) return
    dropCommitted.current = true
    setDrag(null)
    const nextOrder = sessionDragOrder(order, rows, activeDrag, over)
    if (nextOrder !== undefined) saveOrder(nextOrder)
  }
  const rowDrag = (node: SessionNode): RowDragProps => {
    // A blank row keeps its place first, so a drop on it inserts after it.
    const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' => node.blank ? 'after' : half
    return {
      start: () => {
        dropCommitted.current = false
        onStart?.()
        setDrag({ accountKey, sessionId: node.id, over: null })
      },
      active: drag?.accountKey === accountKey,
      marker: drag?.accountKey === accountKey && drag.over?.id === node.id ? drag.over.half : null,
      hover: (half) => {
        setDrag(current => current === null ? current : { ...current, over: { id: node.id, half: normalizeHalf(half) } })
      },
      drop: (half) => {
        if (drag !== null) commitDrag(drag, { id: node.id, half: normalizeHalf(half) })
      },
      end: (claimed) => {
        if (!claimed && drag?.over !== null && drag?.over !== undefined) commitDrag(drag, drag.over)
        else setDrag(null)
        dropCommitted.current = false
      },
    }
  }
  return { drag, setDrag, dropCommitted, rowDrag }
}

/** In-flight Workspace-row drag: source identity plus the current marker. */
interface WorkspaceDragState {
  workspaceId: WorkspaceId
  over: { id: WorkspaceId; half: 'before' | 'after' } | null
}

/** Resolve an insertion side across the Workspace header, descendants, and Sessions. */
function workspaceGroupHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

type SessionTreeProps = Pick<
  WorkspaceBrowserProps,
  'useSessionStatus' | 'startSession' | 'open' | 'renderFactorySlot' | 'useContextMenuOpener' | 'useContextMenu'
  | 'insertWorkspaceBefore' | 'moveSession' | 't' | 'usePanelInfo'
  | 'useSessionAccess' | 'useWorkspaceAccess'
> & PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
> & {
  shortcuts: readonly import('@deepseek-ai/dsh-client-shortcuts/client').ShortcutCatalogEntry[]
  /** Always-mounted Session list snapshot. */
  list: SessionListState
  /** Host account home for POSIX hover-path abbreviation. */
  home?: string | undefined
  /** Workspaces in display order (pinned first, then Host order) with browser-projected Session order. */
  workspaces: readonly WorkspaceView[]
  /** Browser-pinned Workspaces, which show a pinned marker and reorder only among themselves. */
  pinnedWorkspaceIds: readonly string[]
  /** Browser-projected order for Sessions outside every Workspace. */
  ungroupedSessionIds: readonly SessionId[]
  /** Custom sections in display order with their members; they lead the list. */
  sections: readonly SectionView[]
  /** Sessions shown in a custom section instead of their default place. */
  hiddenSessionIds: ReadonlySet<SessionId>
  /** Move a dragged row into a custom section. */
  moveToSection: (memberKey: string, sectionId: string) => void
  /** Whether the current Workspace stream has a complete Host baseline. */
  workspaceReady: boolean
  /** Grouping, ordering, and filter changes replace the view without row motion. */
  animationResetKey: string
  /** Nest Workspaces under their nearest registered ancestors. */
  nestWorkspaces: boolean
  /** Explicit persisted group expansion, including descendants in tree mode. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one Workspace group's expansion. */
  setGroupExpanded: (key: string, expanded: boolean) => void
  /** Save a drag order and select Manual. */
  setSessionOrder: (accountKey: string, order: readonly string[]) => void
  /** Registry-global pin and archive sets plus the archived-visibility choice. */
  rowState: SessionRowState
  /** Switch the archived filter back to the default hide-archived view. */
  onLeaveArchivedOnly: () => void
  /** Open the rename dialog from a row title double-click. */
  onSessionRenameRequest: (sessionId: SessionNode['id'], currentTitle: string) => void
  /** One Session chosen from search that must be exposed and scrolled into view. */
  revealSessionId?: SessionId | undefined
  /** Acknowledge that the chosen Session row has been revealed. */
  onSessionRevealed: (sessionId: SessionId) => void
  /** Session rows in the multi-selection. */
  selectedSessionIds: ReadonlySet<SessionId>
  /** Apply one modifier click to the Session multi-selection over a list's rendered rows. */
  selectSession: WorkspaceBrowserProps['selectSession']
}

/** The list-empty placeholder — a glyph over the text; the archived-only view names its filter and offers the way back. */
function EmptySessions({ rowState, onLeaveArchivedOnly, t }: Pick<SessionTreeProps, 'rowState' | 'onLeaveArchivedOnly' | 't'>) {
  const archivedOnly = rowState.archivedFilter === 'only'
  return (
    <div className={css.emptyState} data-row-key="empty">
      {archivedOnly ? <IconArchiveOutlineRegular size={24} /> : <IconQueueOutlineRegular size={24} />}
      <div>{archivedOnly ? t('empty.noneArchived') : t('empty.none')}</div>
      {archivedOnly && (
        <button type="button" className={css.emptyAction} onClick={onLeaveArchivedOnly}>
          {t('empty.viewOthers')}
        </button>
      )}
    </div>
  )
}

/**
 * Whether one Workspace key sits inside a group root, following the nesting map.
 * @param parents - parent Workspace of each key; an absent entry ends the chain.
 * @param key - Workspace key to test.
 * @param root - group key the chain must reach.
 * @returns true when `key` is `root` or nested below it.
 */
function withinGroupOf(parents: ReadonlyMap<string, WorkspaceId | undefined>, key: string, root: string): boolean {
  for (let owner: string | undefined = key; owner !== undefined; owner = parents.get(owner)) {
    if (owner === root) return true
  }
  return false
}

/** One project row of the tree, bound to the group it expands and creates Sessions in. */
function GroupProjectRow({ group, parents, dropWatermarks, setGroupExpanded, startSession, ...rest }:
Omit<ComponentProps<typeof ProjectRowItem>, 'group' | 'onToggle' | 'onCreate'> & {
  readonly group: GroupNode
  readonly parents: ReadonlyMap<string, WorkspaceId | undefined>
  readonly dropWatermarks: (drop: (key: string) => boolean) => void
  readonly setGroupExpanded: (key: string, expanded: boolean) => void
  readonly startSession: (workspaceId: WorkspaceId) => void
}) {
  const toggle = useCallback((): void => {
    if (group.expanded) dropWatermarks(key => withinGroupOf(parents, key, group.key))
    setGroupExpanded(group.key, !group.expanded)
  }, [dropWatermarks, group.expanded, group.key, parents, setGroupExpanded])
  const create = useCallback((workspaceId: WorkspaceId): void => {
    setGroupExpanded(group.key, true)
    startSession(workspaceId)
  }, [group.key, setGroupExpanded, startSession])
  return <ProjectRowItem {...rest} group={group} onToggle={toggle} onCreate={create} />
}

/** The scrolling session tree; unmounting drops the sessions subscription and the session watermarks. */
function SessionTree({
  list, useSessionStatus, startSession, open, workspaces, ungroupedSessionIds,
  rowState, onLeaveArchivedOnly,
  workspaceReady, animationResetKey, usePanelInfo, useSessionAccess, useWorkspaceAccess,
  onSessionRenameRequest,
  renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenu,
  insertWorkspaceBefore, pinnedWorkspaceIds, moveSession,
  nestWorkspaces, groupExpansion, setGroupExpanded,
  setSessionOrder, home, t,
  revealSessionId, onSessionRevealed, shortcuts, sections, hiddenSessionIds, moveToSection,
  selectedSessionIds, selectSession,
}: SessionTreeProps) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const current = mainViewSessionId(list, panelActive)
  const revealGroup = revealSessionId === undefined || !workspaceReady
    ? undefined
    : owningGroupKey(workspaces, revealSessionId)
  const revealSession = useCallback((node: SessionNode): void => { onSessionRevealed(node.id) }, [onSessionRevealed])
  // Per-group raised watermarks; an absent key means the base watermark.
  const [storedWatermarks, setStoredWatermarks] = useState<Readonly<Record<string, number>>>({})
  // Advances on user-driven watermark changes so AnimatedRows settles them; automatic raises animate.
  const [watermarkMotionKey, setWatermarkMotionKey] = useState(0)
  // Transient drag marker state; the selected mode owns the resulting order.
  const [drag, setDrag] = useState<DragState | null>(null)
  const sessionDropCommitted = useRef(false)
  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)
  const workspaceDropCommitted = useRef(false)
  const [sectionOver, setSectionOver] = useState<string | null>(null)
  const nativeDragActive = drag !== null || workspaceDrag !== null
  useNativeDragAcceptance(nativeDragActive)
  // A pinned current Session shows in the Pinned section, so its group stays as the user left it.
  const currentGroup = current === undefined || !workspaceReady
    || (rowState.pinnedSessionIds.includes(current) && !rowState.archivedSessionIds.includes(current))
    ? undefined
    : owningGroupKey(workspaces, current)
  useEffect(() => {
    if (current === undefined || currentGroup === undefined || Object.hasOwn(groupExpansion, currentGroup)) return
    setGroupExpanded(currentGroup, true)
  }, [current, currentGroup, setGroupExpanded, groupExpansion])
  const parents = useMemo(() => {
    if (!nestWorkspaces) return new Map<string, WorkspaceId | undefined>()
    const keysByPath = new Map(workspaces.map(workspace => [workspace.path, workspace.workspaceId]))
    const paths = [...keysByPath.keys()]
    return new Map<string, WorkspaceId | undefined>(workspaces.map((workspace) => {
      const path = owningParentFolder(workspace.path, paths)
      return [workspace.workspaceId, path === undefined ? undefined : keysByPath.get(path)]
    }))
  }, [nestWorkspaces, workspaces])
  const currentAncestors = useMemo(() => {
    const keys = new Set<string>()
    for (let key = currentGroup === undefined ? undefined : parents.get(currentGroup); key !== undefined; key = parents.get(key)) {
      keys.add(key)
    }
    return keys
  }, [currentGroup, parents])
  const expandedGroups = useMemo(() => {
    const ancestorKeys = new Set<string | undefined>(parents.values())
    return [...workspaces.map(workspace => workspace.workspaceId), UNGROUPED_KEY]
      .filter(key => groupExpansion[key] ?? ancestorKeys.has(key))
  }, [groupExpansion, parents, workspaces])
  const groups = useMemo(
    () => deriveGroups(list, workspaces, rowState, statuses, {
      expandedGroups,
      ungroupedOrder: ungroupedSessionIds,
      hiddenSessionIds,
    }),
    [list, workspaces, rowState, statuses, expandedGroups, ungroupedSessionIds, hiddenSessionIds],
  )
  const sectionRows = useMemo(
    () => sections.map(section => deriveFlat(list, section.sessionIds, rowState, statuses)),
    [list, sections, rowState, statuses],
  )
  useEffect(() => {
    for (let key = revealGroup; key !== undefined; key = parents.get(key)) {
      if (groupExpansion[key] === false || (key === revealGroup && groupExpansion[key] !== true)) {
        setGroupExpanded(key, true)
      }
    }
  }, [groupExpansion, parents, revealGroup, setGroupExpanded])
  const baselines = new Map(groups.map(group => [group.key, Math.max(SESSION_WATERMARK_BASE, requiredWatermark(
    group.sessions,
    current,
    group.key === revealGroup ? revealSessionId : undefined,
  ))]))
  const foldedKeys = new Set(groups.filter(group => !group.expanded).map(group => group.key))
  const underFoldedAncestor = (key: string): boolean => {
    for (let owner = parents.get(key); owner !== undefined; owner = parents.get(owner)) {
      if (foldedKeys.has(owner)) return true
    }
    return false
  }
  // A group hidden by a folded ancestor keeps its own expansion and rows but must not raise its watermark.
  const requiredWatermarks = new Map([...baselines].filter(([key]) => !underFoldedAncestor(key)))
  const sessionWatermarks = raiseWatermarks(storedWatermarks, requiredWatermarks)
  // Raising during render keeps the watermark monotonic without committing a lower frame first.
  if (sessionWatermarks !== storedWatermarks) setStoredWatermarks(marks => raiseWatermarks(marks, requiredWatermarks))
  const dropWatermarks = useCallback((drop: (key: string) => boolean): void => {
    if (!Object.keys(storedWatermarks).some(drop)) return
    setStoredWatermarks(marks => Object.fromEntries(Object.entries(marks).filter(([key]) => !drop(key))))
    setWatermarkMotionKey(key => key + 1)
  }, [storedWatermarks])
  const now = Date.now()
  const commitSessionDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    const group = groups.find(candidate => candidate.key === activeDrag.accountKey)
    if (group === undefined) return
    if (over.id === activeDrag.sessionId) return
    const accountSessionIds = activeDrag.accountKey === UNGROUPED_KEY
      ? ungroupedSessionIds
      : workspaces.find(workspace => workspace.workspaceId === activeDrag.accountKey)?.sessionIds
    if (accountSessionIds === undefined) return
    const renderedSessions = watermarkRows(group.sessions, sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE).rows
    const nextOrder = sessionDragOrder(accountSessionIds, renderedSessions, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(activeDrag.accountKey, nextOrder)
  }
  const commitSessionMove = (activeDrag: DragState, workspaceId: WorkspaceId): void => {
    if (sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    moveSession(activeDrag.sessionId, workspaceId)
  }
  const commitWorkspaceDrag = (
    activeDrag: WorkspaceDragState,
    over: NonNullable<WorkspaceDragState['over']>,
  ): void => {
    if (workspaceDropCommitted.current) return
    workspaceDropCommitted.current = true
    setWorkspaceDrag(null)
    const owner = parents.get(activeDrag.workspaceId)
    const pinned = pinnedWorkspaceIds.includes(activeDrag.workspaceId)
    // Siblings share the parent and the pin partition; the end of either partition is the Host list end.
    const siblings = workspaces.filter(workspace => parents.get(workspace.workspaceId) === owner
      && pinnedWorkspaceIds.includes(workspace.workspaceId) === pinned)
    const rowIndex = siblings.findIndex(workspace => workspace.workspaceId === over.id)
    if (rowIndex === -1) return
    const anchor = over.half === 'before' ? over.id : siblings[rowIndex + 1]?.workspaceId
    if (anchor === activeDrag.workspaceId) return
    const sourceIndex = siblings.findIndex(workspace => workspace.workspaceId === activeDrag.workspaceId)
    const anchorIndex = anchor === undefined
      ? siblings.length
      : siblings.findIndex(workspace => workspace.workspaceId === anchor)
    if (sourceIndex !== -1 && (anchorIndex === sourceIndex || anchorIndex === sourceIndex + 1)) return
    insertWorkspaceBefore(activeDrag.workspaceId, anchor).catch((reason: unknown) => {
      console.warn('workspace reorder rejected:', reason)
    })
  }
  const childrenByParent = useMemo(() => {
    const rendered = new Set(groups.map(group => group.key))
    // A Workspace moved into a section roots there, keeping its descendants.
    const sectionRoots = new Map(sections.flatMap(section =>
      section.workspaceIds.map(workspaceId => [workspaceId, `section:${section.id}`] as const)))
    const children = new Map<string | undefined, GroupNode[]>()
    for (const group of groups) {
      // The archived-only view drops empty groups, so an ancestor may be
      // absent; nest under the nearest rendered one.
      let parent = sectionRoots.get(group.key) ?? parents.get(group.key)
      while (parent !== undefined && !rendered.has(parent) && !parent.startsWith('section:')) parent = parents.get(parent)
      const siblings = children.get(parent)
      if (siblings === undefined) children.set(parent, [group])
      else siblings.push(group)
    }
    return children
  }, [groups, parents, sections])
  const rootGroups = childrenByParent.get(undefined) ?? []
  const workspaceDropAtListStart = sections.length === 0 && rootGroups[0]?.workspaceId !== undefined
    && workspaceDrag?.over?.id === rootGroups[0].workspaceId
    && workspaceDrag.over.half === 'before'

  const rowKeys: string[] = []
  // Selectable rows in rendered order, filled by renderGroup below before any click reads it.
  const sessionOrder: SessionId[] = []
  const onSelect = (sessionId: SessionId, gesture: SessionSelectGesture): void => {
    selectSession(sessionId, gesture, sessionOrder, current)
  }
  const renderGroup = (group: GroupNode, depth: number): ReactNode => {
    const workspaceId = group.workspaceId
    const children = childrenByParent.get(group.key) ?? []
    const compatibleDrag = workspaceDrag !== null && parents.get(workspaceDrag.workspaceId) === parents.get(group.key)
      && pinnedWorkspaceIds.includes(workspaceDrag.workspaceId) === pinnedWorkspaceIds.includes(group.key)
    const watermark = sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE
    const collapsed = watermarkRows(group.sessions, baselines.get(group.key) ?? SESSION_WATERMARK_BASE)
    const visible = watermarkRows(group.sessions, watermark)
    const sessionsExpanded = visible.hiddenCount === 0
    rowKeys.push(`workspace:${group.key}`)
    const childRows = group.expanded ? children.map(child => renderGroup(child, depth + 1)) : []
    const sessions = visible.rows
    for (const node of sessions) {
      rowKeys.push(`session:${node.id}`)
      if (!node.blank) sessionOrder.push(node.id)
    }
    if (collapsed.hiddenCount > 0) rowKeys.push(`overflow:${group.key}`)
    const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId
      ? workspaceDrag.over.half
      : null
    const workspaceDragProps = workspaceId === undefined ? undefined : {
      start: () => {
        workspaceDropCommitted.current = false
        setSectionOver(null)
        setWorkspaceDrag({ workspaceId, over: null })
      },
      end: () => {
        if (workspaceDrag?.over !== null && workspaceDrag?.over !== undefined) {
          commitWorkspaceDrag(workspaceDrag, workspaceDrag.over)
        } else {
          setWorkspaceDrag(null)
        }
        workspaceDropCommitted.current = false
      },
    }
    const hoverWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        setWorkspaceDrag(active => active === null
          ? active
          : { ...active, over: { id: workspaceId, half } })
      }
    const dropWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        commitWorkspaceDrag(workspaceDrag, { id: workspaceId, half })
      }
    // A movable Session from another account moves into this Workspace on a header drop.
    const sessionDrop = workspaceId === undefined || drag === null || drag.movable !== true || drag.accountKey === group.key
      ? undefined
      : {
        over: drag.into === workspaceId,
        hover: () => {
          setDrag(active => active === null || active.into === workspaceId ? active : { ...active, over: null, into: workspaceId })
        },
        leave: () => {
          setDrag(active => active?.into !== workspaceId ? active : { ...active, into: undefined })
        },
        drop: () => { commitSessionMove(drag, workspaceId) },
      }
    return (
    // Group section: header, descendant Workspaces, and own Session rows. The
    // inter-group breathing room is the section's own margin
    // (WorkspaceBrowser.module.css).
      <div
        key={group.key}
        style={{ '--dsh-workspace-indent': `${depth * 12}px` } as CSSProperties}
        className={clsx(
          css.groupSection,
          workspaceMarker === 'before' && css.workspaceDropBefore,
          workspaceMarker === 'after' && css.workspaceDropAfter,
        )}
        onDragOver={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (hoverWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (hoverWorkspace === undefined) {
              e.dataTransfer.dropEffect = 'none'
              if (workspaceDrag.over !== null) setWorkspaceDrag({ ...workspaceDrag, over: null })
            } else {
              e.dataTransfer.dropEffect = 'move'
              hoverWorkspace(workspaceGroupHalf(e))
            }
          }}
        onDrop={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (dropWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (dropWorkspace === undefined) {
              workspaceDropCommitted.current = true
              setWorkspaceDrag(null)
            } else {
              dropWorkspace(workspaceGroupHalf(e))
            }
          }}
      >
        <GroupProjectRow
          newShortcut={shortcuts.find(row => row.id === 'session.new')}
          group={group}
          pinned={workspaceId !== undefined && pinnedWorkspaceIds.includes(workspaceId)}
          renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu} useContextMenuOpener={useContextMenuOpener}
          useWorkspaceAccess={useWorkspaceAccess}
          containsCurrentDescendant={currentAncestors.has(group.key)}
          home={home}
          t={t}
          parents={parents}
          dropWatermarks={dropWatermarks}
          setGroupExpanded={setGroupExpanded}
          startSession={startSession}
          drag={workspaceDragProps}
          sessionDrop={sessionDrop}
        />
        {childRows.length > 0 && (
          <div role="group">
            {childRows}
          </div>
        )}
        {sessions.map((node) => {
        // Session drag never leaves its browser-local account.
          const sameGroupDrag = drag !== null && drag.accountKey === group.key
          const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' =>
            node.blank ? 'after' : half
          const dragProps = {
            start: (movable: boolean) => {
              sessionDropCommitted.current = false
              setSectionOver(null)
              setDrag({ accountKey: group.key, sessionId: node.id, over: null, movable })
            },
            active: sameGroupDrag,
            marker: sameGroupDrag && drag.over?.id === node.id ? drag.over.half : null,
            hover: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates hover on `active`, which is false while the drag state is null. */
              setDrag(d => (d === null ? d : {
                ...d, over: { id: node.id, half: normalizeHalf(half) }, into: undefined,
              }))
            },
            drop: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates drop on `active`, which is false while the drag state is null. */
              if (drag === null) return
              commitSessionDrag(drag, { id: node.id, half: normalizeHalf(half) })
            },
            end: (claimed: boolean) => {
              if (!claimed && drag?.into !== undefined) commitSessionMove(drag, drag.into)
              else if (!claimed && drag?.over !== null && drag?.over !== undefined) commitSessionDrag(drag, drag.over)
              else setDrag(null)
              sessionDropCommitted.current = false
            },
          }
          return (
            <SessionNodeItem
              key={node.id}
              node={node}
              currentId={current}
              now={now}
              onOpen={open}
              onRenameRequest={onSessionRenameRequest}
              renderSlot={renderSlot}
              renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
              useContextMenuOpener={useContextMenuOpener}
              onReveal={node.id === revealSessionId && group.key === revealGroup ? revealSession : undefined}
              drag={dragProps}
              home={home}
              useSessionAccess={useSessionAccess}
              multiSelected={selectedSessionIds.has(node.id)}
              onSelect={node.blank ? undefined : onSelect}
              t={t}
            />
          )
        })}
        {collapsed.hiddenCount > 0 && (
          <button
            type="button"
            className={css.sessionOverflowButton}
            data-row-key={`overflow:${group.key}`}
            aria-expanded={sessionsExpanded}
            onClick={() => {
              if (sessionsExpanded) {
                dropWatermarks(key => key === group.key)
                return
              }
              setStoredWatermarks(marks => ({
                ...marks,
                [group.key]: visible.hiddenCount <= SESSION_WATERMARK_BASE ? Infinity : watermark + SESSION_WATERMARK_BASE,
              }))
              setWatermarkMotionKey(key => key + 1)
            }}
          >
            {sessionsExpanded
              ? t('sessions.collapse')
              : t('sessions.expand', { n: visible.hiddenCount })}
          </button>
        )}
      </div>
    )
  }

  let memberKey: string | undefined
  if (drag !== null) memberKey = `session:${drag.sessionId}`
  else if (workspaceDrag !== null) memberKey = `workspace:${workspaceDrag.workspaceId}`
  const sectionBlocks = renderSections({
    sections, sectionRows, rowKeys, sectionOver, setSectionOver,
    workspaceRows: sectionId => (childrenByParent.get(`section:${sectionId}`) ?? []).map(group => renderGroup(group, 0)),
    memberKey,
    clearMarkers: () => {
      if (drag?.over != null) setDrag({ ...drag, over: null })
      if (workspaceDrag?.over != null) setWorkspaceDrag({ ...workspaceDrag, over: null })
    },
    move: (key, sectionId) => {
      sessionDropCommitted.current = true
      workspaceDropCommitted.current = true
      setDrag(null)
      setWorkspaceDrag(null)
      moveToSection(key, sectionId)
    },
    startDrag: (sectionId, node) => {
      sessionDropCommitted.current = false
      setDrag({ accountKey: `section:${sectionId}`, sessionId: node.id, over: null })
    },
    endDrag: () => {
      setDrag(null)
      sessionDropCommitted.current = false
    },
    rowProps: {
      currentId: current, now, onOpen: open, onRenameRequest: onSessionRenameRequest, renderSlot, renderFactorySlot,
      useContextMenu, useContextMenuOpener, home, useSessionAccess, onSelect, t,
    },
    revealSessionId, revealSession, selectedSessionIds,
  })
  if (groups.length === 0 && sections.length === 0) rowKeys.push('empty')
  const groupRows = rootGroups.map(group => renderGroup(group, 0))
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      {workspaceDropAtListStart && <span className={css.listTopDropIndicator} aria-hidden="true" />}
      <AnimatedRows
        className={clsx(css.list, workspaceDropAtListStart && css.listTopDropActive)}
        role="tree"
        label={t('section.sessions')}
        multiselectable
        rowKeys={rowKeys}
        ready={list.phase === 'ready' && workspaceReady && !nativeDragActive}
        resetKey={JSON.stringify([animationResetKey, watermarkMotionKey])}
      >
        {sectionBlocks}
        {groups.length === 0 && sections.length === 0 && (
          <EmptySessions rowState={rowState} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} />
        )}
        {groupRows}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/** Row props a single-account list passes through to its rows unchanged. */
type ListRowProps = Pick<
  SessionTreeProps,
  | 'open' | 'onSessionRenameRequest' | 'revealSessionId' | 'onSessionRevealed' | 'renderSlot' | 'renderFactorySlot'
  | 'useContextMenu' | 'useContextMenuOpener' | 'useSessionAccess' | 'home' | 'selectedSessionIds'
> & {
  /** Apply one modifier click to a row, over the rows of the list that owns it. */
  onSelect: (sessionId: SessionId, gesture: SessionSelectGesture) => void
}

/** Top-level Session rows of one single-account list, each draggable within it. */
function DraggableSessionRows({
  rows, rowDrag, currentId, open, onSessionRenameRequest, revealSessionId, onSessionRevealed,
  renderSlot, renderFactorySlot, useContextMenu, useContextMenuOpener, useSessionAccess, home,
  selectedSessionIds, onSelect, t,
}: ListRowProps & Pick<SessionTreeProps, 't'> & {
  rows: readonly SessionNode[]
  rowDrag: (node: SessionNode) => RowDragProps
  currentId: SessionId | undefined
}) {
  const now = Date.now()
  const revealSession = useCallback((node: SessionNode): void => { onSessionRevealed(node.id) }, [onSessionRevealed])
  return rows.map(node => (
    <SessionNodeItem
      key={node.id}
      node={node}
      currentId={currentId}
      now={now}
      onOpen={open}
      onRenameRequest={onSessionRenameRequest}
      renderSlot={renderSlot}
      renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
      useContextMenuOpener={useContextMenuOpener}
      onReveal={node.id === revealSessionId ? revealSession : undefined}
      useSessionAccess={useSessionAccess}
      drag={rowDrag(node)}
      home={home}
      multiSelected={selectedSessionIds.has(node.id)}
      onSelect={node.blank ? undefined : onSelect}
      t={t}
    />
  ))
}

/** The flat "In one list" body: every session is one draggable top-level row. */
function FlatList({
  list, sessionIds, rowState, onLeaveArchivedOnly, useSessionStatus, usePanelInfo, setSessionOrder, workspaceReady,
  animationResetKey, t, sections, hiddenSessionIds, moveToSection, selectedSessionIds, selectSession, ...rowProps
}: Omit<ListRowProps, 'onSelect'> & Pick<
  SessionTreeProps,
  | 'useSessionStatus'
  | 'usePanelInfo'
  | 'setSessionOrder'
  | 'workspaceReady'
  | 'animationResetKey'
  | 'rowState'
  | 'onLeaveArchivedOnly'
  | 't'
  | 'sections'
  | 'hiddenSessionIds'
  | 'moveToSection'
  | 'selectedSessionIds'
  | 'selectSession'
> & {
  list: SessionListState
  sessionIds: readonly SessionId[]
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const rows = useMemo(
    () => deriveFlat(list, sessionIds.filter(id => !hiddenSessionIds.has(id)), rowState, statuses),
    [list, sessionIds, hiddenSessionIds, rowState, statuses],
  )
  const sectionRows = useMemo(
    () => sections.map(section => deriveFlat(list, section.sessionIds, rowState, statuses)),
    [list, sections, rowState, statuses],
  )
  const [sectionOver, setSectionOver] = useState<string | null>(null)
  const { drag, setDrag, dropCommitted, rowDrag } = useListRowDrag(FLAT_SESSION_ORDER_KEY, sessionIds, rows, (order) => {
    setSessionOrder(FLAT_SESSION_ORDER_KEY, order)
  }, () => { setSectionOver(null) })
  const currentId = mainViewSessionId(list, panelActive)
  // Selectable rows in rendered order; custom-section rows select within their own block.
  const sessionOrder = useMemo(() => rows.filter(row => !row.blank).map(row => row.id), [rows])
  const revealSession = useCallback((node: SessionNode): void => { rowProps.onSessionRevealed(node.id) }, [rowProps.onSessionRevealed])
  const onSelect = useCallback((sessionId: SessionId, gesture: SessionSelectGesture): void => {
    selectSession(sessionId, gesture, sessionOrder, currentId)
  }, [selectSession, sessionOrder, currentId])
  const rowKeys: string[] = []
  const sectionBlocks = renderSections({
    sections, sectionRows, rowKeys, sectionOver, setSectionOver,
    workspaceRows: () => [],
    memberKey: drag === null ? undefined : `session:${drag.sessionId}`,
    clearMarkers: () => { if (drag?.over != null) setDrag({ ...drag, over: null }) },
    move: (key, sectionId) => {
      dropCommitted.current = true
      setDrag(null)
      moveToSection(key, sectionId)
    },
    startDrag: (sectionId, node) => {
      dropCommitted.current = false
      setDrag({ accountKey: `section:${sectionId}`, sessionId: node.id, over: null })
    },
    endDrag: () => {
      setDrag(null)
      dropCommitted.current = false
    },
    rowProps: {
      currentId, now: Date.now(), onOpen: rowProps.open, onRenameRequest: rowProps.onSessionRenameRequest,
      renderSlot: rowProps.renderSlot, renderFactorySlot: rowProps.renderFactorySlot,
      useContextMenu: rowProps.useContextMenu, useContextMenuOpener: rowProps.useContextMenuOpener,
      home: rowProps.home, useSessionAccess: rowProps.useSessionAccess, onSelect, t,
    },
    revealSessionId: rowProps.revealSessionId, revealSession, selectedSessionIds,
  })
  rowKeys.push(...rows.length === 0 && sections.length === 0 ? ['empty'] : rows.map(row => `session:${row.id}`))
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      <AnimatedRows
        className={clsx(css.list, css.flatList)}
        role="tree"
        label={t('section.sessions')}
        multiselectable
        rowKeys={rowKeys}
        ready={list.phase === 'ready' && workspaceReady && drag === null}
        resetKey={animationResetKey}
      >
        {sectionBlocks}
        {rows.length === 0 && sections.length === 0 && (
          <EmptySessions rowState={rowState} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} />
        )}
        <DraggableSessionRows
          {...rowProps}
          rows={rows}
          rowDrag={rowDrag}
          currentId={currentId}
          selectedSessionIds={selectedSessionIds}
          onSelect={onSelect}
          t={t}
        />
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/**
 * The Pinned section: a heading over every pinned Session, above Recents in
 * every grouping mode. Rows keep their status and update time, open like list
 * rows, and drag to reorder within the section. It renders nothing while no
 * Session is pinned.
 */
function PinnedSessions({
  list, sessionIds, rowState, setOrder, useSessionStatus, usePanelInfo, workspaceReady, t, selectedSessionIds, selectSession,
  ...rowProps
}: Omit<ListRowProps, 'onSelect' | 'selectedSessionIds'> & Pick<
  SessionTreeProps,
  'useSessionStatus' | 'usePanelInfo' | 'workspaceReady' | 'rowState' | 'selectedSessionIds' | 'selectSession' | 't'
> & {
  list: SessionListState
  /** Every pinned Session id in Pinned section order. */
  sessionIds: readonly SessionId[]
  /** Save the dragged Pinned section order. */
  setOrder: (order: readonly SessionId[]) => void
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const rows = useMemo(
    () => derivePinned(list, sessionIds, rowState, statuses),
    [list, sessionIds, rowState, statuses],
  )
  const { drag, rowDrag } = useListRowDrag(PINNED_ACCOUNT_KEY, sessionIds, rows, setOrder)
  const currentId = mainViewSessionId(list, panelActive)
  const sessionOrder = useMemo(() => rows.filter(row => !row.blank).map(row => row.id), [rows])
  const onSelect = useCallback((sessionId: SessionId, gesture: SessionSelectGesture): void => {
    selectSession(sessionId, gesture, sessionOrder, currentId)
  }, [selectSession, sessionOrder, currentId])
  if (rows.length === 0) return null
  return (
    <section className={clsx(css.pinned, css.wide)} aria-label={t('section.pinned')} data-sidebar-pinned="">
      <div className={css.pinnedHeading}>
        <span className={css.sectionLabel}>{t('section.pinned')}</span>
      </div>
      <HoverCardGroup>
        <AnimatedRows
          className={clsx(css.pinnedList)}
          role="tree"
          label={t('section.pinned')}
          multiselectable
          rowKeys={rows.map(row => `session:${row.id}`)}
          ready={list.phase === 'ready' && workspaceReady && drag === null}
          resetKey=""
        >
          <DraggableSessionRows
            {...rowProps}
            rows={rows}
            rowDrag={rowDrag}
            currentId={currentId}
            selectedSessionIds={selectedSessionIds}
            onSelect={onSelect}
            t={t}
          />
        </AnimatedRows>
      </HoverCardGroup>
    </section>
  )
}

/**
 * The Recents section: a foldable heading over every Session that needs
 * attention and the newest others across every Workspace, up to the Host-synced
 * `recentSessionLimit`. It renders nothing while no Session qualifies, while the
 * limit is `0`, or before the browser receives the limit.
 */
function RecentSessions({
  list, workspaces, rowState, collapsed, onCollapsedChange, open, useSessionStatus, usePanelInfo, useRecentSessionLimit, t,
}: Pick<WorkspaceBrowserProps, 'useSessionStatus' | 'usePanelInfo' | 'useRecentSessionLimit' | 't'> & {
  list: SessionListState
  workspaces: readonly WorkspaceView[]
  rowState: SessionRowState
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  open: (sessionId: SessionId) => void
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const limit = useRecentSessionLimit(value => value ?? 0)
  const rows = useMemo(
    () => limit === 0 ? [] : deriveRecents(list, workspaces, rowState, statuses, limit),
    [list, workspaces, rowState, statuses, limit],
  )
  if (rows.length === 0) return null
  const currentId = mainViewSessionId(list, panelActive)
  return (
    <section className={clsx(css.recents, css.wide)} aria-label={t('section.recents')}>
      <button
        type="button"
        className={css.recentsHeading}
        aria-expanded={!collapsed}
        onClick={() => { onCollapsedChange(!collapsed) }}
      >
        <span className={css.sectionLabel}>{t('section.recents')}</span>
        <IconTriangleRightFillRegular className={clsx(css.recentsArrow, !collapsed && css.recentsArrowOpen)} />
      </button>
      {!collapsed && (
        <div className={css.recentsList}>
          {rows.map(node => (
            <RecentSessionItem key={node.id} node={node} currentId={currentId} onOpen={open} t={t} />
          ))}
        </div>
      )}
    </section>
  )
}

interface RemoteSearchState {
  query: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  items: readonly SessionSearchResultItem[]
  hasMore: boolean
}

/** Flat search body: local metadata matches plus the current Host result page. */
function SearchResults({
  useSessions,
  useSessionStatus,
  open,
  onUnarchive,
  workspaces,
  archivedSessionIds,
  archivedFilter,
  query,
  remote,
  resultLimit,
  usePanelInfo,
  useSessionAccess,
  t,
}: Pick<WorkspaceBrowserProps, 'useSessions' | 'useSessionStatus' | 'open' | 't' | 'usePanelInfo' | 'useSessionAccess'> & {
  workspaces: readonly WorkspaceView[]
  archivedSessionIds: readonly SessionNode['id'][]
  /** Search matches follow the archived filter selected for the list. */
  archivedFilter: ArchivedFilter
  /** Unarchive an archived result row in place. */
  onUnarchive: (id: SessionNode['id']) => void
  query: string
  remote: RemoteSearchState
  resultLimit: number
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const list = useSessions(s => s)
  const statuses = useSessionStatus(s => s)
  const currentRemote = remote.query === query
    ? remote
    : { query, status: 'loading' as const, items: [], hasMore: false }
  // The Session list republishes while replies run; each republish updates the
  // previous index so unchanged titles, labels, and ids keep their preparation.
  const [built, setBuilt] = useState(() => ({
    list, workspaces, archivedSessionIds, archivedFilter,
    index: sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter),
  }))
  let index = built.index
  if (built.list !== list || built.workspaces !== workspaces
    || built.archivedSessionIds !== archivedSessionIds || built.archivedFilter !== archivedFilter) {
    index = sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter, built.index)
    setBuilt({ list, workspaces, archivedSessionIds, archivedFilter, index })
  }
  const results = useMemo(
    () => deriveSearchResults(
      list,
      workspaces,
      query,
      archivedSessionIds,
      archivedFilter,
      statuses,
      currentRemote,
      resultLimit,
      index,
    ),
    [list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit, index],
  )
  const pending = currentRemote.status === 'loading'
  const currentId = mainViewSessionId(list, panelActive)

  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list}>
        <div className={css.searchTree} role="tree" aria-label={t('search.results.aria')}>
          {results.items.map(result => (
            <SearchResultItem
              key={result.id}
              result={result}
              currentId={currentId}
              onOpen={open}
              onUnarchive={onUnarchive}
              useSessionAccess={useSessionAccess}
              t={t}
            />
          ))}
        </div>
        {pending && (
          /* Two skeleton rows on an empty list, one when local matches already
             show and only the content hits are outstanding. */
          <div role="status" aria-label={t('search.pending')}>
            {(results.items.length === 0 ? [0, 1] : [0]).map(i => (
              <div key={i} className={css.skeletonRow} aria-hidden="true">
                <span className={css.skeletonDot} />
                <span className={css.skeletonBars}>
                  <span className={css.skeletonBar} />
                  <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
                </span>
              </div>
            ))}
          </div>
        )}
        {!pending && results.items.length === 0 && (
          <div className={css.empty}>{t('search.noMatches')}</div>
        )}
        {results.hasMore && (
          <div className={css.searchStatus}>
            {t('search.hasMore', { n: resultLimit })}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Render the browsing region.
 * @param props - composed slot props (shell owner share + store + injected actions).
 * @returns the region element tree.
 */
export function WorkspaceBrowser({
  wide,
  usePanelInfo,
  expandSidebar,
  useSectionScroller,
  useSessions,
  useSessionStatus,
  useSessionAccess,
  useWorkspaceAccess,
  useWorkspaces,
  useStore,
  actions,
  startSession,
  open,
  requestSessionRename,
  notifyArchivedNotOpenable,
  useWorkspaceActionRequest, settleWorkspaceAction,
  useSectionActionRequest, requestSectionAction, settleSectionAction,
  deleteWorkspace,
  insertWorkspaceBefore,
  moveSession,
  unarchiveSession,
  createWorkspace,
  searchSessions,
  searchResultLimit,
  useDirectoryFlow,
  useHeaderActionCount,
  useHostInfo,
  useShortcuts,
  useWorkspaceShortcuts,
  useRecentSessionLimit,
  requestSearch,
  requestAddWorkspace,
  closeAddWorkspace,
  setDirectoryBusy,
  useSessionSelection,
  selectSession,
  clearSessionSelection,
  renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenu, useRemoteAccess,
  t,
}: WorkspaceBrowserProps) {
  const home = useHostInfo(info => info.home)
  const shortcuts = useShortcuts(rows => rows)
  const searchShortcut = shortcuts.find(row => row.id === 'session.search')
  // Search sits beside New Session, which the sidebar omits without
  // `session/create`; the region then shows its own search control.
  const searchBesideNewSession = useRemoteAccess('session/create')
  const searchControl = !searchBesideNewSession && (
    <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} side="bottom" delayMs={500} portal>
      <button
        type="button"
        className={css.iconButton}
        aria-label={t('search.sessions.aria')}
        aria-keyshortcuts={searchShortcut?.aria}
        data-session-search-trigger=""
        onClick={requestSearch}
      >
        <IconSearchOutlineRegular size={wide ? 16 : 18} />
      </button>
    </Tooltip>
  )
  const addShortcut = shortcuts.find(row => row.id === 'workspace.add')
  const shortcutState = useWorkspaceShortcuts(state => state)
  // Ordering remains live while the rail or search replaces the list body.
  const list = useSessions(state => state)
  const storedWorkspaces = useWorkspaces(state => state.items)
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const workspaces = useMemo(
    () => storedWorkspaces.map(workspace => ({
      ...workspace,
      title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
    })),
    [storedWorkspaces, defaultWorkspaceName],
  )
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceStreamState = useWorkspaces(state => state.state)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const pinnedSessionIds = useWorkspaces(state => state.pinnedSessionIds)
  // Live occupancy of this surface's directory-flow hole (the same source the
  // flow reads): a composition without a picking affordance can add nothing.
  const directoryFlowAvailable = useDirectoryFlow(occupied => occupied)
  // Registered header actions. The rail's header is the add button alone, so only the wide header counts them.
  const headerActionCount = useHeaderActionCount(count => count)
  const headerActions = wide ? headerActionCount : 0
  const groupBy = useStore(s => s.groupBy)
  const orderBy = useStore(s => s.orderBy)
  // Persisted view blobs written before the archived filter existed rehydrate
  // without the field; they read as the default hide-archived view.
  const archivedFilter = useStore(s => s.archivedFilter ?? 'default')
  const groupExpansion = useStore(s => s.groupExpansion)
  // View blobs written before Recents existed rehydrate without the field; they read as unfolded.
  const recentsCollapsed = useStore(s => s.recentsCollapsed ?? false)
  const sessionOrderByAccount = useStore(s => s.sessionOrderByAccount)
  // View blobs written before custom sections existed rehydrate without them; they read as none.
  const customSections = useStore(s => s.customSections ?? NO_SECTIONS)
  const sectionMembers = useStore(s => s.sectionMembers ?? NO_SECTION_MEMBERS)
  // View blobs written before the Pinned section existed rehydrate without the field; they read as empty.
  const pinnedSessionOrder = useStore(s => s.pinnedSessionOrder)
  // View blobs written before project pins existed rehydrate without the field; they read as none pinned.
  const pinnedWorkspaceIds = useStore(s => s.pinnedWorkspaceIds ?? EMPTY_IDS)
  // Archived sessions are not openable: the row stays visible under the
  // filter but a click explains instead of navigating.
  const selectedIds = useSessionSelection(selection => selection.ids)
  const selectedSessionIds = useMemo(() => new Set(selectedIds), [selectedIds])
  const guardedOpen = useCallback((sessionId: SessionId): void => {
    clearSessionSelection()
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    open(sessionId)
  }, [archivedSessionIds, clearSessionSelection, notifyArchivedNotOpenable, open])
  const leaveArchivedOnly = useCallback((): void => { actions.setArchivedFilter('default') }, [actions])
  const workspaceReady = workspacePhase === 'ready' && workspaceStreamState !== 'loading'
  const currentRowId = currentRowSessionId(list)
  const currentBlank = currentRowId !== undefined && list.byId[currentRowId]?.blank === true ? currentRowId : undefined
  const ungroupedMemberIds = useMemo(() => {
    const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
    return list.ids.filter(id => list.byId[id] !== undefined && !accounted.has(id))
  }, [list, workspaces])
  const orderState = useMemo(
    () => ({ pinnedSessionIds, archivedSessionIds }),
    [archivedSessionIds, pinnedSessionIds],
  )
  const rowState = useMemo<SessionRowState>(
    () => ({ ...orderState, archivedFilter }),
    [orderState, archivedFilter],
  )
  const flatMemberIds = useMemo(() => sessionMemberIds(list), [list])
  // Manual order has no saved positions inside a custom section, so sections fall back to recency.
  const timeOrder = orderBy === 'created' ? orderByCreation : orderByRecency
  const orderedPinnedSessionIds = useMemo(
    () => orderPinned(pinnedSessionIds, pinnedSessionOrder),
    [pinnedSessionIds, pinnedSessionOrder],
  )
  const pinnedSection = useMemo(
    () => new Set(pinnedSectionIds(list, orderedPinnedSessionIds, rowState)),
    [list, orderedPinnedSessionIds, rowState],
  )
  // Pinned projects lead; both partitions keep the Host order, so a drag inside one maps onto Host positions.
  const orderedWorkspaces = useMemo(() => [
    ...workspaces.filter(workspace => pinnedWorkspaceIds.includes(workspace.workspaceId)),
    ...workspaces.filter(workspace => !pinnedWorkspaceIds.includes(workspace.workspaceId)),
  ].map((workspace) => {
    const memberIds = workspace.sessionIds
    const baseOrder = orderBy !== 'manual'
      ? timeOrder(memberIds, list.byId)
      : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState)
    return {
      ...workspace,
      sessionIds: pinCurrentBlank(
        baseOrder,
        currentBlank !== undefined && memberIds.includes(currentBlank) ? currentBlank : undefined,
      ),
    }
  }), [currentBlank, list.byId, orderBy, orderState, pinnedWorkspaceIds, sessionOrderByAccount, timeOrder, workspaces])
  const orderedUngroupedSessionIds = useMemo(() => {
    const baseOrder = orderBy !== 'manual'
      ? timeOrder(ungroupedMemberIds, list.byId)
      : reconcileManualOrder(ungroupedMemberIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && ungroupedMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, timeOrder, ungroupedMemberIds])
  const orderedFlatSessionIds = useMemo(() => {
    const baseOrder = orderBy !== 'manual'
      ? timeOrder(flatMemberIds, list.byId)
      : reconcileManualOrder(flatMemberIds, sessionOrderByAccount[FLAT_SESSION_ORDER_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && flatMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, flatMemberIds, list.byId, orderBy, orderState, sessionOrderByAccount, timeOrder])
  const sectionViews = useMemo<SectionView[]>(() => {
    const workspaceIds = new Set<string>(workspaces.map(workspace => workspace.workspaceId))
    return customSections.map((section) => {
      const sessionIds: SessionId[] = []
      const sectionWorkspaceIds: string[] = []
      for (const [key, sectionId] of Object.entries(sectionMembers)) {
        if (sectionId !== section.id) continue
        const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
        if (kind === 'session' && list.byId[id as SessionId] !== undefined) sessionIds.push(id as SessionId)
        else if (kind === 'workspace' && workspaceIds.has(id)) sectionWorkspaceIds.push(id)
      }
      return { id: section.id, name: section.name, sessionIds: timeOrder(sessionIds, list.byId), workspaceIds: sectionWorkspaceIds }
    })
  }, [customSections, list.byId, sectionMembers, timeOrder, workspaces])
  const sectionSessionIds = useMemo(
    () => new Set(sectionViews.flatMap(section => section.sessionIds)),
    [sectionViews],
  )
  const activeSessionOrders = useMemo<Readonly<Record<string, readonly SessionId[]>>>(() => Object.fromEntries([
    ...orderedWorkspaces.map(workspace => [workspace.workspaceId, workspace.sessionIds] as const),
    [UNGROUPED_KEY, orderedUngroupedSessionIds] as const,
    [FLAT_SESSION_ORDER_KEY, orderedFlatSessionIds] as const,
  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])
  useEffect(() => {
    if (workspacePhase !== 'ready') return
    actions.retainAccountKeys([
      UNGROUPED_KEY,
      FLAT_SESSION_ORDER_KEY,
      ...workspaces.map(workspace => workspace.workspaceId),
    ])
  }, [actions.retainAccountKeys, workspacePhase, workspaces])
  useEffect(() => {
    if (list.phase !== 'ready' || workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    // A first prompt can end blank pinning before the Workspace baseline arrives.
    // Preserve saved members until that baseline can establish departures.
    const changed: Record<string, readonly string[]> = {}
    for (const [key, ids] of Object.entries(activeSessionOrders)) {
      if (key !== FLAT_SESSION_ORDER_KEY && workspacePhase !== 'ready') continue
      const saved = sessionOrderByAccount[key] ?? []
      if (ids[0] !== currentBlank || saved[0] === currentBlank) continue
      changed[key] = [currentBlank, ...saved.filter(id => id !== currentBlank)]
    }
    if (Object.keys(changed).length > 0) actions.syncSessionOrders(changed)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspacePhase,
    workspaceReady,
  ])
  useEffect(() => {
    if (list.phase !== 'ready' || !workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    const moved = Object.entries(activeSessionOrders).some(([key, ids]) =>
      ids[0] === currentBlank && sessionOrderByAccount[key]?.[0] !== currentBlank)
    if (moved) actions.syncSessionOrders(activeSessionOrders)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspaceReady,
  ])
  const saveSessionOrder = useCallback((accountKey: string, order: readonly string[]): void => {
    actions.setSessionOrder(accountKey, order, activeSessionOrders)
  }, [actions, activeSessionOrders])
  // The query outlives the tree and the input (both wide-only) so collapsing
  // does not silently drop an in-progress filter.
  const [query, setQuery] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [searchSpacingMotionEnabled, setSearchSpacingMotionEnabled] = useState(false)
  const [searchOnExpand, setSearchOnExpand] = useState(false)
  const [lastSearchRequest, setLastSearchRequest] = useState(0)
  // Search state must commit before the effect expands the shell's external store.
  if (lastSearchRequest !== shortcutState.searchRequest) {
    setLastSearchRequest(shortcutState.searchRequest)
    if (shortcutState.searchRequest !== 0) {
      setSearchExpanded(true)
      setSearchSpacingMotionEnabled(wide)
      if (!wide) setSearchOnExpand(true)
    }
  }
  // Search gestures animate spacing; entering wide layout from the rail lands at its final geometry.
  if (!wide && searchSpacingMotionEnabled) setSearchSpacingMotionEnabled(false)
  const changeSearchExpanded = useCallback((expanded: boolean): void => {
    setSearchSpacingMotionEnabled(wide)
    setSearchExpanded(expanded)
  }, [wide])
  const [revealSessionId, setRevealSessionId] = useState<SessionId | undefined>(undefined)
  const normalizedQuery = sanitizeSearchQuery(query).trim()
  const [remoteSearch, setRemoteSearch] = useState<RemoteSearchState>({
    query: '',
    status: 'idle',
    items: [],
    hasMore: false,
  })
  const searchRoot = useRef<HTMLDivElement | null>(null)
  const searchInput = useRef<HTMLInputElement | null>(null)
  const browserRoot = useRef<HTMLDivElement | null>(null)
  // The list area is this section's own vertical scroller; the sidebar hands wheel
  // scrolling over its viewport to it once the navigation has moved away.
  const { bindScrollerRef } = useSectionScroller()
  const focusSearch = useCallback(() => {
    searchInput.current?.focus({ preventScroll: true })
  }, [])
  // Hiding the focused field would drop focus to the document body, so a
  // keyboard dismissal hands it back to the search control first.
  const dismissSearch = (): void => {
    setQuery('')
    searchInput.current?.ownerDocument.querySelector<HTMLElement>('[data-session-search-trigger]')?.focus({ preventScroll: true })
    changeSearchExpanded(false)
  }
  // Section-header ＋ opens the picker menu (same popover in wide and rail
  // states; the menu anchors on this button).
  const wsPickerOpen = shortcutState.addRequested
  const wsPlusRef = useRef<HTMLButtonElement>(null)
  const pickFlow = useRef<WorkspacePickFlowHandle>(null)
  // The flow below adopts a header action's directory as it adopts one of its own picks. An action that answers
  // after this region is gone finds no flow and adds nothing.
  const addWorkspace = useCallback(async (path: string): Promise<boolean> => await pickFlow.current?.adopt(path) ?? false, [])
  const workspaceActionRequest = useWorkspaceActionRequest(value => value)
  const sectionActionRequest = useSectionActionRequest(value => value)

  const openSearchResult = useCallback((sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    setRevealSessionId(sessionId)
    setQuery('')
    changeSearchExpanded(false)
    open(sessionId)
  }, [archivedSessionIds, changeSearchExpanded, notifyArchivedNotOpenable, open])
  const openRecent = useCallback((sessionId: SessionId): void => {
    setRevealSessionId(sessionId)
    open(sessionId)
  }, [open])
  const acknowledgeSessionReveal = useCallback((sessionId: SessionId): void => {
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }, [])
  useEffect(() => {
    if (normalizedQuery !== '') setRevealSessionId(undefined)
  }, [normalizedQuery])
  // A pinned Session is revealed in the Pinned section, so the list does not unfold its Workspace for it.
  const listRevealSessionId = revealSessionId !== undefined && pinnedSection.has(revealSessionId)
    ? undefined
    : revealSessionId

  // Rail search = expand + land in the search box: the flag arms before the
  // expand request; once the shell flips wide the input mounts and takes focus.
  useEffect(() => {
    if (wide && searchOnExpand) {
      const timer = window.setTimeout(() => {
        focusSearch()
        setSearchOnExpand(false)
      }, EXPAND_SLIDE_MS)
      return () => { window.clearTimeout(timer) }
    }
  }, [wide, searchOnExpand, focusSearch])
  useEffect(() => {
    if (shortcutState.searchRequest === 0) return
    closeAddWorkspace()
    if (!wide || browserRoot.current?.closest('[inert]')) {
      setSearchOnExpand(true)
      expandSidebar()
    } else focusSearch()
  }, [shortcutState.searchRequest, focusSearch])

  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    focusSearch()
  }, [wide, searchExpanded, searchOnExpand, focusSearch])

  // Outside-click dismissal stays off while the rail gesture is in flight
  // (searchOnExpand): the rail click flips the shell wide and mounts this
  // listener during its own dispatch, then keeps bubbling to document with
  // the now-unmounted rail control as its target — outside searchRoot, so the
  // listener would dismiss the search that click just opened.
  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    const onClick = (event: MouseEvent): void => {
      if (!(event.target instanceof Element) || searchRoot.current?.contains(event.target) === true) return
      // The search control beside New Session requests search; it must not also dismiss it.
      if (event.target.closest('[data-session-search-trigger]') !== null) return
      searchInput.current?.blur()
      if (normalizedQuery !== '') return
      changeSearchExpanded(false)
    }
    document.addEventListener('click', onClick)
    return () => { document.removeEventListener('click', onClick) }
  }, [normalizedQuery, wide, searchExpanded, searchOnExpand])

  useEffect(() => {
    if (normalizedQuery === '') {
      setRemoteSearch({ query: '', status: 'idle', items: [], hasMore: false })
      return
    }
    const controller = new AbortController()
    setRemoteSearch({
      query: normalizedQuery,
      status: 'loading',
      items: [],
      hasMore: false,
    })
    const timer = window.setTimeout(() => {
      searchSessions(normalizedQuery, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'ready',
          items: result.items,
          hasMore: result.hasMore,
        })
      }).catch(() => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'error',
          items: [],
          hasMore: false,
        })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [normalizedQuery, searchSessions])

  // The search results' restore button; the row actions own the rest of the
  // Session verbs as slot entries.
  const onSessionUnarchive = useCallback((sessionId: SessionNode['id']) => {
    unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }, [unarchiveSession])
  const pickOrder = useCallback((mode: SessionOrderBy): void => {
    actions.setOrderBy(mode, activeSessionOrders)
  }, [actions, activeSessionOrders])
  const newSection = useCallback((): void => { requestSectionAction({ action: 'create' }) }, [requestSectionAction])
  const renderDirectoryFlow = useCallback(
    (owner: DirectoryFlowOwnerProps) => renderSlot('sidebar.workspaces.directoryFlow', owner),
    [renderSlot],
  )
  const pickWorkspace = useCallback((workspaceId: WorkspaceId): void => {
    closeAddWorkspace()
    startSession(workspaceId, { clearPreviousDraft: false })
  }, [closeAddWorkspace, startSession])
  const closePicker = useCallback((): void => { closeAddWorkspace() }, [closeAddWorkspace])
  return (
    <div ref={browserRoot} className={clsx(css.root, !wide && css.rail)}>
      {/* Search replaces Pinned and Recents, so the field sits directly below New Session. */}
      {wide && !searchExpanded && (
        <PinnedSessions
          list={list}
          sessionIds={orderedPinnedSessionIds}
          rowState={rowState}
          setOrder={actions.setPinnedSessionOrder}
          useSessionStatus={useSessionStatus}
          useSessionAccess={useSessionAccess}
          usePanelInfo={usePanelInfo}
          open={guardedOpen}
          onSessionRenameRequest={requestSessionRename}
          workspaceReady={workspaceReady}
          revealSessionId={revealSessionId}
          onSessionRevealed={acknowledgeSessionReveal}
          renderSlot={renderSlot}
          renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
          useContextMenuOpener={useContextMenuOpener}
          home={home}
          selectedSessionIds={selectedSessionIds}
          selectSession={selectSession}
          t={t}
        />
      )}
      {wide && !searchExpanded && (
        <RecentSessions
          list={list}
          workspaces={workspaces}
          rowState={rowState}
          collapsed={recentsCollapsed}
          onCollapsedChange={actions.setRecentsCollapsed}
          open={openRecent}
          useSessionStatus={useSessionStatus}
          usePanelInfo={usePanelInfo}
          useRecentSessionLimit={useRecentSessionLimit}
          t={t}
        />
      )}
      <div className={clsx(css.sectionHeader, wide && searchSpacingMotionEnabled && css.searchSpacingMotion)} data-sidebar-workspace-header="">
        {wide && (
          <span className={clsx(css.sectionLabel, css.wide, searchExpanded && css.sectionLabelHidden)}>
            {groupBy === 'flat' ? t('section.sessions') : t('section.workspaces')}
          </span>
        )}
        {/* The field opens from the search control beside New Session or its
            shortcut, takes the title's place, and collapses the actions. It
            stays mounted while hidden, so a query typed before it closes survives. */}
        {wide && (
          <div className={clsx(css.searchSlot, searchExpanded && css.searchSlotExpanded)}>
            <div
              ref={searchRoot}
              className={clsx(css.search, searchExpanded && css.searchExpanded)}
              hidden={!searchExpanded}
              onClick={focusSearch}
            >
              <span className={css.searchIcon} aria-hidden="true">
                <IconSearchOutlineRegular size={11} />
              </span>
              <input
                ref={searchInput}
                className={css.searchInput}
                type="text"
                placeholder={t('search.placeholder')}
                maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
                value={query}
                onChange={(e) => { setQuery(sanitizeSearchQuery(e.target.value)) }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  dismissSearch()
                }}
              />
              <button
                type="button"
                className={css.clearButton}
                aria-label={t('search.clear')}
                onClick={(e) => {
                  e.stopPropagation()
                  dismissSearch()
                }}
              >
                <IconCloseFillRegular />
              </button>
            </div>
          </div>
        )}
        <div className={clsx(css.headerActions, wide && searchExpanded && css.headerActionsHidden)}>
          {searchControl}
          {wide && (
            <ViewOptionsMenu
              groupBy={groupBy}
              orderBy={orderBy}
              archivedFilter={archivedFilter}
              onGroupPick={actions.setGroupBy}
              onOrderPick={pickOrder}
              onNewSection={newSection}
              onArchivedFilterPick={actions.setArchivedFilter}
              t={t}
            />
          )}
          {/* Adding is the button's one action, so a composition with no
              picking affordance has nothing to offer here: the region hides the
              button rather than leaving a dead one in the header. */}
          {directoryFlowAvailable && (
            <Tooltip label={t('workspace.add')} shortcutKeys={addShortcut?.keys} side="bottom" delayMs={500} portal>
              <button
                ref={wsPlusRef}
                type="button"
                className={css.iconButton}
                aria-label={t('workspace.add')}
                aria-keyshortcuts={addShortcut?.aria}
                onClick={() => {
                  requestAddWorkspace()
                }}
              >
                <IconProjectAddOutlineRegular size={wide ? 16 : 18} />
              </button>
            </Tooltip>
          )}
        </div>
        {/* Actions other packages register, in a cluster of their own that exists only while one is registered. It
            animates its width with the cluster before it, so it is told how many buttons it holds. */}
        {headerActions > 0 && (
          <div
            className={clsx(css.headerActions, css.headerActionList, searchExpanded && css.headerActionsHidden)}
            style={{ '--workspace-header-action-count': headerActions } as CSSProperties}
          >
            {renderSlot('sidebar.workspaces.header.action', { busy: shortcutState.directoryBusy, addWorkspace })}
          </div>
        )}
        {/* Add flow + its error dialog (same package — direct composition). */}
        <WorkspacePickFlow
          t={t}
          open={wsPickerOpen}
          anchorRef={wsPlusRef}
          useWorkspaces={useWorkspaces}
          createWorkspace={createWorkspace}
          useDirectoryFlow={useDirectoryFlow}
          renderDirectoryFlow={renderDirectoryFlow}
          addOnly
          ref={pickFlow}
          onBusyChange={setDirectoryBusy}
          side="right"
          onPick={pickWorkspace}
          onClose={closePicker}
        />
      </div>

      {/* Always-mounted seat keeps the region's flex slot while the list
          itself is wide-only. */}
      <div ref={wide ? bindScrollerRef : undefined} className={css.listArea} data-sidebar-list-area="">
        {wide && normalizedQuery !== '' && (
          <SearchResults
            usePanelInfo={usePanelInfo}
            useSessionAccess={useSessionAccess}
            useSessions={useSessions}
            useSessionStatus={useSessionStatus}
            open={openSearchResult}
            onUnarchive={onSessionUnarchive}
            workspaces={workspaces}
            archivedSessionIds={archivedSessionIds}
            archivedFilter={archivedFilter}
            query={normalizedQuery}
            remote={remoteSearch}
            resultLimit={searchResultLimit}
            t={t}
          />
        )}
        {wide && normalizedQuery === '' && groupBy === 'flat' && (
          <FlatList
            useSessionAccess={useSessionAccess}
            usePanelInfo={usePanelInfo}
            list={list}
            sessionIds={orderedFlatSessionIds}
            rowState={rowState}
            onLeaveArchivedOnly={leaveArchivedOnly}
            workspaceReady={workspaceReady}
            animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}`}
            useSessionStatus={useSessionStatus}
            open={guardedOpen}
            onSessionRenameRequest={requestSessionRename}
            renderSlot={renderSlot}
            renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
            useContextMenuOpener={useContextMenuOpener}
            setSessionOrder={saveSessionOrder}
            revealSessionId={listRevealSessionId}
            onSessionRevealed={acknowledgeSessionReveal}
            sections={sectionViews}
            hiddenSessionIds={sectionSessionIds}
            moveToSection={actions.moveToSection}
            home={home}
            selectedSessionIds={selectedSessionIds}
            selectSession={selectSession}
            t={t}
          />
        )}
        {wide && normalizedQuery === '' && groupBy !== 'flat' && (
          <SessionTree
            useSessionAccess={useSessionAccess}
            useWorkspaceAccess={useWorkspaceAccess}
            usePanelInfo={usePanelInfo}
            list={list}
            shortcuts={shortcuts}
            useSessionStatus={useSessionStatus}
            onSessionRenameRequest={requestSessionRename}
            renderSlot={renderSlot}
            renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
            useContextMenuOpener={useContextMenuOpener}
            workspaces={orderedWorkspaces}
            ungroupedSessionIds={orderedUngroupedSessionIds}
            workspaceReady={workspaceReady}
            nestWorkspaces={groupBy === 'workspace-tree'}
            animationResetKey={`${groupBy}/${orderBy}/${archivedFilter}`}
            groupExpansion={groupExpansion}
            setGroupExpanded={actions.setGroupExpanded}
            setSessionOrder={saveSessionOrder}
            rowState={rowState}
            onLeaveArchivedOnly={leaveArchivedOnly}
            startSession={startSession}
            open={guardedOpen}
            insertWorkspaceBefore={insertWorkspaceBefore}
            pinnedWorkspaceIds={pinnedWorkspaceIds}
            moveSession={moveSession}
            revealSessionId={listRevealSessionId}
            onSessionRevealed={acknowledgeSessionReveal}
            sections={sectionViews}
            hiddenSessionIds={sectionSessionIds}
            moveToSection={actions.moveToSection}
            home={home}
            selectedSessionIds={selectedSessionIds}
            selectSession={selectSession}
            t={t}
          />
        )}
      </div>

      {workspaceActionRequest !== null && <WorkspaceDialogs key={`${workspaceActionRequest.action}/${workspaceActionRequest.workspaceId}`}
        request={workspaceActionRequest} workspaces={workspaces} deleteWorkspace={deleteWorkspace}
        settleWorkspaceAction={settleWorkspaceAction} t={t} />}
      {sectionActionRequest !== null && <SectionDialog
        key={sectionActionRequest.action === 'create' ? 'create' : `${sectionActionRequest.action}/${sectionActionRequest.sectionId}`}
        request={sectionActionRequest} createSection={actions.createSection} renameSection={actions.renameSection}
        deleteSection={actions.deleteSection} settle={settleSectionAction} t={t} />}
    </div>
  )
}
