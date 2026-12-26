/**
 * The review tab: one turn's changed files behind a file selector, with the
 * selected file's turn-start and turn-end comparison drawn unified or side by
 * side, wrapped or scrolling, and controls to open the file itself. In a git
 * repository the tab also reverts a file or one hunk after confirmation,
 * stages and unstages the file, and commits the staged changes; outside one
 * it stays read-only and says so.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import {
  Button, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCompareSplitOutlineRegular, IconInspectOutlineRegular,
  IconNowrapFillRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconWrapFillRegular, Input, Menu, Modal, PathLabel, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { fileAddressFor, resolveWorkingDirectory, resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkspaceChangedFile } from '@deepseek-ai/dsh-workspace-changes/types'
import { changedFileUrl, changesDiffUrl, changesReviewUrl, changesSummaryUrl, parseChangesReviewAddress } from '../changes.ts'
import type { ChangesDiffStore } from './changes-diff.ts'
import type { ChangesActionPhase, ChangesReviewController } from './changes-review.ts'
import type { ChangesSummaryStore } from './changes-summary.ts'
import type { PresentedOpenController } from './present-open.ts'
import type { ChangesReviewParams } from './review-definition.ts'
import type { createReviewStore } from './review-store.ts'
import type { NS } from './locales.ts'
import { FileDiff } from './FileDiff.tsx'
import diffCss from './FileDiff.module.css'
import css from './ReviewTab.module.css'

const GROUPED = new Intl.NumberFormat('en-US')

/** Summary and comparison reads, desktop metadata, and the native open supplied by the plugin. */
export interface ReviewInjected {
  hooks: {
    changesSummary: ObservableSnapshot<ReturnType<ChangesSummaryStore['state']['getSnapshot']>>
    changesDiff: ObservableSnapshot<ReturnType<ChangesDiffStore['state']['getSnapshot']>>
    presentedOpen: ObservableSnapshot<ReturnType<PresentedOpenController['state']['getSnapshot']>>
    presentedHost: ObservableSnapshot<ReturnType<PresentedOpenController['host']['getSnapshot']>>
    changesReview: ObservableSnapshot<ReturnType<ChangesReviewController['state']['getSnapshot']>>
    changesAction: ObservableSnapshot<ReturnType<ChangesReviewController['actions']['getSnapshot']>>
  }
  loadChangesSummary: ChangesSummaryStore['load']
  loadChangesDiff: ChangesDiffStore['load']
  loadChangesReview: ChangesReviewController['load']
  revertChange: ChangesReviewController['revert']
  stageChange: ChangesReviewController['stage']
  commitChanges: ChangesReviewController['commit']
  reloadPresentedHost: PresentedOpenController['loadHost']
  openChanged: PresentedOpenController['openChanged']
}

/** The body's composed props: the tab it draws, its store, its injected face, and its copy. */
export type ReviewTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsStore<ReturnType<typeof createReviewStore>>
  & InjectFace<ReviewInjected> & PropsLocale<typeof NS> & PropsRenderSlots<'deliverables.review.file.actions'>

/** The file index a navigation names, when it names one. */
function navigatedIndex(params: unknown): number | undefined {
  const index = (params as ChangesReviewParams | undefined)?.index
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined
}

/** Added and deleted line counts in the card's colors. */
function Counts({ file, t }: { file: WorkspaceChangedFile } & PropsLocale<typeof NS>): ReactNode {
  if (file.binary === true) return <span className={css.label}>{t('changes.binary')}</span>
  if (file.oversized === true) return <span className={css.label}>{t('changes.oversized')}</span>
  return <>
    <span className={css.added}>{t('changes.added', { count: GROUPED.format(file.added) })}</span>
    <span className={css.deleted}>{t('changes.deleted', { count: GROUPED.format(file.deleted) })}</span>
  </>
}

/** The copy that reports an action's settled phase, or undefined when there is nothing to report. */
function phaseMessage(phase: ChangesActionPhase | undefined, t: PropsLocale<typeof NS>['t']): string | undefined {
  if (phase === undefined || phase.kind === 'running') return undefined
  if (phase.kind === 'committed') return t('review.committed', { commit: phase.commit })
  switch (phase.reason) {
    case 'not-git': return t('review.readOnly')
    case 'conflict': return t('review.conflict')
    case 'unavailable': return t('review.unavailable')
    case 'empty': return t('review.nothingToCommit')
    case 'failed': return t('review.gitFailed', { detail: phase.detail ?? '' })
    case 'error': return t('review.actionError')
  }
}

/** A revert awaiting confirmation: the whole file, or one hunk by its index in the comparison. */
interface PendingRevert { hunk: number | undefined }

/**
 * The review type's body, registered under `sidebar.right.pane.tab` as `changes-review`.
 * @param props - composed slot props.
 * @returns the selected file's comparison behind the file selector, or the state that stands in for it.
 */
export function ReviewTab({
  useTabInfo, sessionId, useSession, useProjection, useStore, actions, useChangesSummary, useChangesDiff,
  usePresentedOpen, usePresentedHost, useChangesReview, useChangesAction,
  loadChangesSummary, loadChangesDiff, loadChangesReview, reloadPresentedHost, openChanged,
  revertChange, stageChange, commitChanges, t, renderSlot,
}: ReviewTabProps): ReactNode {
  const { tab } = useTabInfo()
  const { navigation, signal } = tab
  const coordinates = useMemo(() => parseChangesReviewAddress(tab.contentId), [tab.contentId])
  if (coordinates === undefined) throw new Error(`ui-deliverables: not a review address "${tab.contentId}"`)
  const { seq } = coordinates
  const cwd = resolveWorkingDirectory(useProjection('workingDirectory'), useSession(s => s.cwd))
  const summary = useChangesSummary(value => value[changesSummaryUrl(sessionId, seq)])
  const state = useStore(store => store.byTab[tab.id])
  const host = usePresentedHost(value => value)
  // Every navigation to this tab applies its file index once; the first one seeds the tab's choices.
  useEffect(() => {
    if (state?.navigated === navigation.revision) return
    actions.navigated(tab.id, navigation.revision, navigatedIndex(navigation.params) ?? state?.index ?? 0)
  }, [state, navigation.revision, navigation.params, actions, tab.id])
  useEffect(() => {
    const forget = (): void => { actions.forget(tab.id) }
    signal.addEventListener('abort', forget, { once: true })
    return () => { signal.removeEventListener('abort', forget) }
  }, [signal, actions, tab.id])
  // A summary that stands settles the read; only a cleared one (a replaced connection) reads again here.
  const summaryRead = useRef<string | null>(null)
  useEffect(() => {
    const url = changesSummaryUrl(sessionId, seq)
    if (summary !== undefined && summaryRead.current === url) return
    summaryRead.current = url
    void loadChangesSummary(sessionId, seq)
  }, [summary, sessionId, seq, loadChangesSummary])
  useEffect(() => {
    if (host === null) void reloadPresentedHost()
  }, [host, reloadPresentedHost])
  const files = typeof summary === 'object' ? summary.files : []
  // Listed paths are relative to the directory the turn started in, which the Session may have left since.
  const turnCwd = typeof summary === 'object' ? summary.cwd : undefined
  // A navigated index the summary does not list falls back to the first file.
  const index = state !== undefined && files[state.index] !== undefined ? state.index : 0
  const file = files[index]
  const diffState = useChangesDiff(value => file === undefined ? undefined : value[changesDiffUrl(sessionId, seq, index)])
  useEffect(() => {
    if (file !== undefined && diffState === undefined) void loadChangesDiff(sessionId, seq, index)
  }, [file, diffState, sessionId, seq, index, loadChangesDiff])
  const phase = usePresentedOpen(value => file === undefined ? undefined : value[changedFileUrl(sessionId, seq, index)])
  const review = useChangesReview(value => value[changesReviewUrl(sessionId, seq)])
  const action = useChangesAction(value => value[changesReviewUrl(sessionId, seq)])
  useEffect(() => {
    if (typeof summary === 'object' && review === undefined) void loadChangesReview(sessionId, seq)
  }, [summary, review, sessionId, seq, loadChangesReview])
  const [menuOpen, setMenuOpen] = useState(false)
  const [pending, setPending] = useState<PendingRevert | null>(null)
  const [message, setMessage] = useState('')
  const git = typeof review === 'object' && review.git ? review : undefined
  // A record whose repository is gone still lists the turn, without any file it could act on.
  const repositoryGone = git !== undefined && git.files.every(file => !file.stageable && !file.revertible)
  const reviewFile = git?.files[index]
  const running = action?.kind === 'running'
  const feedback = phaseMessage(action, t)
  const confirmRevert = useCallback((hunk: number | undefined): void => {
    setPending(null)
    void revertChange(sessionId, seq, index, hunk)
  }, [index, revertChange, seq, sessionId])
  const commit = useCallback((): void => {
    void commitChanges(sessionId, seq, message).then((committed) => { if (committed) setMessage('') })
  }, [commitChanges, message, seq, sessionId])
  const split = state?.split === true
  const wrap = state?.wrap === true
  const native = host !== null && host !== 'error' && host.available && phase !== 'nativeUnavailable'
  let summaryState: 'loading' | 'missing' | 'error' | 'ready'
  if (summary === undefined || summary === 'loading') summaryState = 'loading'
  else if (summary === 'missing') summaryState = 'missing'
  else if (summary === 'error') summaryState = 'error'
  else summaryState = 'ready'
  const closeMenu = useCallback((): void => { setMenuOpen(false) }, [])
  const selectFile = useCallback((id: string): void => {
    actions.selected(tab.id, Number(id))
    setMenuOpen(false)
  }, [actions, tab.id])
  const retryDiff = useCallback((): void => { void loadChangesDiff(sessionId, seq, index) }, [loadChangesDiff, sessionId, seq, index])
  const retrySummary = useCallback((): void => { void loadChangesSummary(sessionId, seq) }, [loadChangesSummary, sessionId, seq])
  const onMessageChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setMessage(event.target.value) }, [])
  const closePending = useCallback((): void => { setPending(null) }, [])
  const confirmPending = useCallback((): void => { confirmRevert(pending?.hunk) }, [confirmRevert, pending])
  return (
    <div className={`${diffCss.root} ${css.root}`} data-changes-review data-review-state={summaryState}>
      <div className={diffCss.header}>
        {file === undefined
          ? <span className={css.selectorLabel}>{t('review.title', { turn: String(coordinates.turn) })}</span>
          : <Menu className={css.selector} open={menuOpen} autoFocus portal align="start" dense onClose={closeMenu}
            anchor={<button type="button" className={css.selectorButton} aria-haspopup="menu" aria-expanded={menuOpen}
              aria-label={t('review.selectFile')} title={file.display} data-review-file={file.path}
              onClick={() => { setMenuOpen(value => !value) }}>
              <PathLabel path={file.display} />
              <IconChevronDownOutlineRegular size={12} />
            </button>}
            items={files.map((entry, at) => ({ id: String(at), label: <span className={css.item}>
              <span className={css.itemPath}>{entry.display}</span>
              <span className={css.itemCounts}><Counts file={entry} t={t} /></span>
            </span> }))}
            selectedId={String(index)}
            onSelect={selectFile} />}
        {file !== undefined && <span className={css.counts}><Counts file={file} t={t} /></span>}
        <span className={css.tools}>
          <Tooltip label={t(split ? 'review.unified' : 'review.split')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-pressed={split} aria-label={t('review.splitAria')} data-review-tool="split"
              onClick={() => { actions.toggledSplit(tab.id) }}>
              <IconCompareSplitOutlineRegular className={css.compareIcon} />
            </button>
          </Tooltip>
          <Tooltip label={t(wrap ? 'review.nowrap' : 'review.wrap')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-pressed={wrap} aria-label={t('review.wrapAria')} data-review-tool="wrap"
              onClick={() => { actions.toggledWrap(tab.id) }}>
              {wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
            </button>
          </Tooltip>
          {file !== undefined && <Tooltip label={t('review.openFile')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-label={t('review.openFileAria', { name: file.display })} data-review-tool="open-file"
              onClick={() => { tab.actions.openResource(fileAddressFor(sessionId, cwd, resolveWorkspacePath(turnCwd, file.path))) }}>
              <IconInspectOutlineRegular />
            </button>
          </Tooltip>}
          {file !== undefined && reviewFile?.stageable === true && <Tooltip label={t(reviewFile.staged ? 'review.unstage' : 'review.stage')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-pressed={reviewFile.staged} aria-label={t('review.stagedAria', { name: file.display })}
              data-review-tool="stage" disabled={running} onClick={() => { void stageChange(sessionId, seq, index, !reviewFile.staged) }}>
              {reviewFile.staged ? <IconCheckOutlineRegular /> : <IconPlusOutlineRegular />}
            </button>
          </Tooltip>}
          {file !== undefined && reviewFile?.revertible === true && <Tooltip label={t(reviewFile.reverted ? 'review.fileReverted' : 'review.revertFile')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-label={t('review.revertFileAria', { name: file.display })} data-review-tool="revert"
              disabled={running || reviewFile.reverted} onClick={() => { setPending({ hunk: undefined }) }}>
              <IconRefreshOutlineRegular />
            </button>
          </Tooltip>}
          {file !== undefined && renderSlot('deliverables.review.file.actions', {
            actionUrl: changedFileUrl(sessionId, seq, index), available: native,
            pending: phase === 'opening' || phase === 'revealing',
            onAction: (action, application) => openChanged(sessionId, seq, index, action, application),
          })}
        </span>
      </div>
      {typeof review === 'object' && !review.git && <p className={css.notice} data-review-notice="read-only">{t('review.readOnly')}</p>}
      {repositoryGone && files.length > 0 && <p className={css.notice} data-review-notice="repository-gone">{t('review.repositoryGone')}</p>}
      {feedback !== undefined && <p className={css.notice} role={action?.kind === 'failed' ? 'alert' : 'status'}
        data-review-notice={action?.kind}>{feedback}</p>}
      {summaryState === 'loading' && <p className={diffCss.status} role="status">{t('diff.loading')}</p>}
      {summaryState === 'missing' && <p className={diffCss.status}>{t('diff.missing')}</p>}
      {summaryState === 'error' && <div className={diffCss.status}>
        <span>{t('diff.error')}</span>
        <Button size="sm" onClick={retrySummary}>{t('presented.retry')}</Button>
      </div>}
      {file !== undefined && <FileDiff state={diffState} split={split} wrap={wrap} t={t}
        retry={retryDiff}
        hunkActions={git === undefined ? undefined : {
          disabled: running,
          reverted: position => reviewFile?.reverted === true || reviewFile?.revertedHunks.includes(position) === true,
          onRevert: (position) => { setPending({ hunk: position }) },
        }} />}
      {git !== undefined && !repositoryGone && <form className={css.commit} data-review-commit
        onSubmit={(event) => { event.preventDefault(); commit() }}>
        <Input className={css.commitMessage as string} value={message} placeholder={t('review.commitPlaceholder')} aria-label={t('review.commitPlaceholder')}
          onChange={onMessageChange} />
        <Button type="submit" variant="primary" size="sm" disabled={running || !git.hasStaged || message.trim() === ''}>
          {t('review.commit')}
        </Button>
      </form>}
      {file !== undefined && <Modal open={pending !== null} onClose={closePending} tone="warning" closeLabel={t('review.close')}
        title={t(pending?.hunk === undefined ? 'review.confirmFileTitle' : 'review.confirmHunkTitle')}
        description={t(pending?.hunk === undefined ? 'review.confirmFile' : 'review.confirmHunk', { name: file.display })}
        footer={<>
          <Button variant="secondary" onClick={closePending}>{t('review.cancel')}</Button>
          <Button variant="primary" data-modal-autofocus data-review-confirm onClick={confirmPending}>{t('review.confirmRevert')}</Button>
        </>} />}
    </div>
  )
}
