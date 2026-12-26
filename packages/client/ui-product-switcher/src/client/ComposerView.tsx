/**
 * The Composer surface: a main panel that hands main the center column's
 * rectangle for the native Composer view.
 *
 * Composer is a main panel rather than a window-covering layer. The frame's
 * `main` keyed slot swaps the center column while the sidebar, the drag rows
 * and the window chrome stay mounted, so both products share one shell: the
 * product switcher in the sidebar logo row is the only switcher, the sidebar
 * keeps working, and the frame does not redraw a bar of its own. The native
 * view covers exactly the column this panel occupies, and nothing is drawn
 * above the frame.
 *
 * When the sidebar is collapsed on Desktop the frame mounts its `shell.leading`
 * seat over the top-left corner — the place the traffic lights and the reopen
 * control occupy. Native views paint above the document, so the reported
 * rectangle starts below that band while the seat is mounted; the seat stays
 * visible and clickable, exactly as it does over every other main panel.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ComposerBounds, ComposerSwitcherState } from './composer-bridge.ts'
import type { ProductSwitcherInjected } from './contract.ts'
import css from './ComposerView.module.css'

/** Everything the surface needs, so a component test can drive it without a bridge. */
export interface ComposerSurfaceProps {
  /** Latest state main pushed. */
  state: ComposerSwitcherState
  /** Localized copy of the `productSwitcher` namespace. */
  t: TranslateNS<'productSwitcher'>
  /** @param bounds - view rectangle in CSS px of window content coordinates. */
  show: (bounds: ComposerBounds) => Promise<void>
  /** @param bounds - view rectangle in CSS px of window content coordinates. */
  setBounds: (bounds: ComposerBounds) => Promise<void>
  /** Detach the native view; the sidecar keeps running. */
  hide: () => Promise<void>
  /** Retry a Composer that gave up. */
  retryComposer: () => Promise<void>
  /** Show the failure's crash report in the system file manager. */
  revealReport: () => Promise<void>
}

/**
 * The band the frame's window-chrome seat occupies at the top of the frame,
 * read from the element the frame mounts for it. Zero whenever the seat is not
 * mounted, which is every ordinary layout: the center column then starts clear
 * of the traffic lights.
 * @returns the reserved top inset in CSS px.
 */
function chromeInset(): number {
  if (document.querySelector('[data-shell-leading]') === null) return 0
  const declared = getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-top-clearance')
  return Number.parseFloat(declared) || 0
}

/**
 * The frame element, which carries the sidebar presentation attributes.
 * @returns the frame, or null in a document without one.
 */
function frameElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-sidebar-drawer], [data-sidebar-collapsed]')
    ?? document.querySelector<HTMLElement>('main, #root')
}

/**
 * Whether a narrow-window sidebar drawer currently covers the center column.
 * The drawer is ordinary DOM and slides over the content; a native view paints
 * above the document and would bury it, so the view detaches while it is open.
 * @returns true while the drawer is open.
 */
function drawerOpen(): boolean {
  const frame = frameElement()
  if (frame === null || !frame.hasAttribute('data-sidebar-drawer')) return false
  return !frame.hasAttribute('data-sidebar-collapsed')
}

/**
 * The failure block: the fixed headline, the recorded cause, the pins that need no
 * retry, and the actions a retry or a report can offer.
 * @param props - the lifecycle state, the actions, and localized copy.
 * @returns the failure block.
 */
function FailureStatus({ state, retryComposer, revealReport, t }:
Pick<ComposerSurfaceProps, 'state' | 'retryComposer' | 'revealReport' | 't'>) {
  const detailId = useId()
  // A report is revealed in the file manager; a report that disappeared since it
  // was written keeps the action in place rather than turning into a second failure.
  const [revealFailed, setRevealFailed] = useState(false)
  const retry = useCallback((): void => {
    void retryComposer().catch(() => { /* the pushed state carries the failure */ })
  }, [retryComposer])
  const showReport = useCallback((): void => {
    void revealReport().then(() => { setRevealFailed(false) }, () => { setRevealFailed(true) })
  }, [revealReport])
  const cause = state.error
  const permanent = state.incompatible === true
  return (
    <div className={css.status}>
      {/* The live region carries only the copy; the actions stay outside it. */}
      <div role="status" className={css.message}>
        <span>
          {permanent ? t('status.incompatible') : t('status.failed')}
        </span>
        {state.codexRestartRequired === true && <span>{t('status.codexRestart')}</span>}
      </div>
      {/* The cause is the sidecar's own diagnostic text, so it is shown verbatim,
          wrapped, and selectable for a bug report instead of behind a tooltip. */}
      {cause === undefined
        ? null
        : (
          <div className={css.detail}>
            <span className={css.detailLabel} id={detailId}>{t('status.details')}</span>
            <pre className={css.cause} aria-labelledby={detailId}>{cause}</pre>
          </div>
        )}
      {revealFailed ? <span className={css.hint}>{t('status.revealFailed')}</span> : null}
      <div className={css.actions}>
        {/* A permanent cause fails the same way on every attempt; it needs an update or a fix, not a retry. */}
        {permanent
          ? null
          : (
            <Button variant="outline" className={css.retry}
              onClick={retry}>
              {t('status.retry')}
            </Button>
          )}
        {state.reportPath === undefined
          ? null
          : (
            <Button variant="outline" className={css.retry}
              onClick={showReport}>
              {t('status.showLog')}
            </Button>
          )}
      </div>
    </div>
  )
}

/**
 * Placeholder occupying the native view's area while it is not attached.
 * @param props - the lifecycle state, the actions, and localized copy.
 * @returns the progress or failure block, or null when the view is attached.
 */
function LifecycleStatus({ state, retryComposer, revealReport, t }:
Pick<ComposerSurfaceProps, 'state' | 'retryComposer' | 'revealReport' | 't'>) {
  if (state.status === 'ready') return null
  if (state.status === 'failed') {
    return <FailureStatus state={state} retryComposer={retryComposer} revealReport={revealReport} t={t} />
  }
  return (
    <div className={css.status}>
      <span className={css.progress} role="status">
        <StateDot state="ongoing" size={24} />
        <span className={css.message}>
          {state.status === 'restarting'
            ? t('status.restarting', { attempt: state.attempt ?? 1 })
            : t('status.starting')}
        </span>
      </span>
    </div>
  )
}

/**
 * Whether the native view can cover this column without hiding the document.
 *
 * The view paints above the document, so it is only worth attaching when
 * Composer has a document of its own to show: `starting` loads it against the
 * sidecar coming up, and `ready` is live. `restarting` is a dead document over
 * a restarting sidecar and `failed` has no sidecar at all — here the column
 * belongs to the placeholder and its Retry action. A standalone Composer that
 * owns routing draws the "running separately" notice instead. Main enforces the
 * same rule; this mirror only avoids asking for an attachment it would refuse.
 * @param state - latest state main pushed.
 * @returns true when the view should cover the column.
 */
function attachable(state: ComposerSwitcherState): boolean {
  if (state.status !== 'starting' && state.status !== 'ready') return false
  return state.ownership !== 'external'
}

/**
 * @param props - the lifecycle state, the bridge commands, and localized copy.
 * @returns the center column reserved for the native Composer view.
 */
export function ComposerSurface({ state, t, show, setBounds, hide, retryComposer, revealReport }: ComposerSurfaceProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const dragRow = useRef<HTMLDivElement>(null)
  // Latest commands, read through a ref so attaching runs once per mount.
  //
  // These must not be effect dependencies: main answers every command with a
  // full state push, which re-renders this document and hands down new function
  // identities. Depending on them re-attached on every push, and each re-attach
  // published again — an IPC feedback loop that grew the heap until the renderer
  // died. Mounting once breaks that cycle.
  const commands = useRef({ show, setBounds, hide })
  commands.current = { show, setBounds, hide }
  // Whether the native view may cover the column, read through a ref so the
  // mount effect can consult the latest state without depending on it.
  const canAttach = attachable(state)
  const canAttachNow = useRef(canAttach)
  canAttachNow.current = canAttach
  // The mount effect installs its attach/detach routine here so a status change
  // can re-run it; the effect itself must not depend on the state, or every
  // pushed state would re-attach and publish again (see the note above). It is
  // unset until that effect has run, and cleared again on unmount.
  const resync = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    const element = viewport.current
    const row = dragRow.current
    /* v8 ignore next -- the panel always renders its viewport and drag row before effects run. */
    if (element === null || row === null) return
    let attached = false
    const bounds = (): ComposerBounds => {
      const rect = element.getBoundingClientRect()
      // Native views paint above the document, so the frame's window-chrome
      // seat and this panel's drag row would end up underneath one. Starting
      // the view below both keeps the traffic lights, the reopen control and
      // the window drag reachable.
      const inset = Math.max(chromeInset(), row.getBoundingClientRect().height)
      return { x: rect.x, y: rect.y + inset, width: rect.width, height: Math.max(0, rect.height - inset) }
    }
    // A narrow-window drawer is document content sliding over this column; a
    // native view over it would bury the sidebar the user just opened, so the
    // view yields for as long as the drawer is open. The same holds whenever
    // Composer is not serving: the column then belongs to the placeholder.
    const sync = (): void => {
      if (drawerOpen() || !canAttachNow.current) {
        if (!attached) return
        attached = false
        void commands.current.hide().catch(() => { /* window teardown may remove the IPC receiver */ })
        return
      }
      if (attached) return
      attached = true
      // Failures surface through the state main pushes, so a rejected command
      // never needs a second error path here.
      void commands.current.show(bounds()).catch(() => { /* state carries the failure */ })
    }
    resync.current = sync
    sync()
    const track = (): void => {
      if (!attached) return
      void commands.current.setBounds(bounds()).catch(() => { /* the view may be detaching */ })
    }
    const observer = new ResizeObserver(track)
    observer.observe(element)
    window.addEventListener('resize', track)
    const frame = frameElement()
    let presentation: MutationObserver | undefined
    if (frame !== null) {
      presentation = new MutationObserver(() => { sync() })
      presentation.observe(frame, { attributes: true, attributeFilter: ['data-sidebar-drawer', 'data-sidebar-collapsed'] })
    }
    return () => {
      resync.current = undefined
      observer.disconnect()
      presentation?.disconnect()
      window.removeEventListener('resize', track)
      void commands.current.hide().catch(() => { /* window teardown may remove the IPC receiver */ })
    }
  }, [])
  // Attach and detach as Composer starts, restarts, gives up or regains
  // ownership. Without this the view would outlive the document it belongs to
  // and keep painting over the placeholder main had just asked us to show.
  useEffect(() => { resync.current?.() }, [canAttach])
  return (
    <div ref={viewport} className={css.surface} role="region" aria-label={t('region.label')}>
      {/* The Composer document declares no window drag, so the panel keeps its own row above the view. */}
      <div ref={dragRow} className={css.dragBand} data-window-drag aria-hidden="true" />
      {/* A standalone Composer owns routing; there is no view to attach here. */}
      {state.ownership === 'external'
        ? (
          <div className={css.banner} role="status">
            <span className={css.bannerTitle}>{t('status.external')}</span>
            <span className={css.bannerDetail}>{t('status.externalDetail')}</span>
          </div>
        )
        : <LifecycleStatus state={state} retryComposer={retryComposer} revealReport={revealReport} t={t} />}
    </div>
  )
}

/** Full props of the `main` panel occupant. */
export type ComposerViewProps =
  PropsRuntime<'main'>
  & InjectFace<ProductSwitcherInjected>
  & PropsLocale<'productSwitcher'>

/**
 * @param props - the live product/state snapshot, the compose/attach commands, and localized copy.
 * @returns the Composer surface while Composer is selected, else null (the frame keeps the Conversation).
 */
export function ComposerView({ useSwitcher, show, setBounds, hide, retry, revealReport, t }: ComposerViewProps) {
  const product = useSwitcher(current => current.product)
  const state = useSwitcher(current => current.state)
  if (product !== 'composer') return null
  return <ComposerSurface state={state} t={t}
    show={show} setBounds={setBounds} hide={hide} retryComposer={retry} revealReport={revealReport} />
}
