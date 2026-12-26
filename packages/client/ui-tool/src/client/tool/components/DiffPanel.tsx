/** One file-mutation call's whole diff in a right-Sidebar content tab. */
import { useCallback, useMemo } from 'react'
import { DiffBlock, FileTypeIcon } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DiffHunk } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { fileAddressFor, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import { diffBlockLabels } from '../models/primitive-labels.ts'
import css from './DiffPanel.module.css'

/** Kind of the content tab that shows one call's diff. */
export const DIFF_PANEL_KIND = 'tool-diff'

/** Transient content a file-mutation row hands its diff tab. */
export interface DiffPanelContent {
  /** Host path of the changed file, resolved against the Session directory. */
  readonly path: string
  /** The hunks the row's card shows. */
  readonly diffs: readonly DiffHunk[]
}

type DiffPanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'conversation'>

/** Read the tab's content; a reloaded content tab carries none. */
function contentOf(params: unknown): DiffPanelContent | undefined {
  return typeof params === 'object' && params !== null && 'diffs' in params ? params as DiffPanelContent : undefined
}

/**
 * Show the complete diff without the chat row's height cap; its open-file action
 * opens the file in this pane's Sidebar.
 * @param props - tab information, Session, and conversation copy.
 * @returns the diff, or the expired state after a reload.
 */
export function DiffPanel({ useTabInfo, sessionId, t }: DiffPanelProps) {
  const { tab } = useTabInfo()
  const content = contentOf(tab.navigation.params)
  const labels = useMemo(() => diffBlockLabels(t), [t])
  const diffs = useMemo(() => content === undefined ? [] : [...content.diffs], [content])
  const openFile = useCallback((): void => {
    if (content === undefined) return
    tab.actions.openResource(fileAddressFor(sessionId, undefined, content.path))
  }, [content, sessionId, tab.actions])
  return <section className={css.body} aria-label={t('diff.panelTitle')} data-tool-diff-panel>
    {content === undefined
      ? <p className={css.status} role="status">{t('diff.panelExpired')}</p>
      : <DiffBlock diffs={diffs} labels={labels} maxLines={Infinity}
        onOpenFile={openFile} />}
  </section>
}

/**
 * Name the tab after the changed file.
 * @param props - tab information and conversation copy.
 * @returns the file glyph and name, or the generic title without content.
 */
export function DiffPanelTitle({ useTabInfo, t }: DiffPanelProps) {
  const content = contentOf(useTabInfo().tab.navigation.params)
  return content === undefined
    ? <>{t('diff.panelTitle')}</>
    : <><FileTypeIcon path={content.path} size={16} className={css.titleIcon} />{pathPartsOf(content.path).name}</>
}
