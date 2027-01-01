import { useCallback } from 'react'
import { toolFileInject, type ToolFileInjected } from '../file-menu.ts'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { IconEditOutlineRegular, type DiffHunk } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ToolCallViewProps } from '../../contract/slots.ts'
import { diffCardModel } from '../models/diff-card-model.ts'
import { toolRowModel } from '../models/tool-call-model.ts'
import { ToolRow } from '../components/ToolRow.tsx'
import { DIFF_PANEL_KIND, DiffPanel, DiffPanelTitle, type DiffPanelContent } from '../components/DiffPanel.tsx'
import { CONVERSATION_NS as NS } from '../../locale.ts'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** Transient hunks supplied when a file-mutation row opens its diff panel. */
    'tool-diff': DiffPanelContent
  }
}

/** Tab implementation id of the diff panel. */
const DIFF_PANEL_ID = '@deepseek-ai/dsh-client-ui-tool/diff'

/** File-mutation row services: path resolution and the optional Sidebar diff panel. */
export interface FileMutationInjected extends ToolFileInjected {
  /** Whether the right Sidebar can show a diff panel. */
  hooks: { diffPanel: ObservableSnapshot<boolean> }
  /**
   * Open one call's hunks in the right Sidebar, reusing that call's tab.
   * @param callId - the call whose diff is shown.
   * @param path - the changed file as the call names it.
   * @param diffs - the hunks the row's card shows.
   */
  openDiffPanel: (callId: string, path: string, diffs: readonly DiffHunk[]) => void
}

type FileMutationRowProps = ToolCallViewProps & InjectFace<FileMutationInjected> & PropsLocale<'conversation'>
const FILE_MUTATION_ICON = <IconEditOutlineRegular size={14} />

const CONTENT_FIELDS = ['content', 'old_string', 'new_string']
const KILOBYTE = 1024

/** Kilobytes of decoded input at every stage; null before any content field arrives. */
function contentKilobytes(block: FileMutationRowProps['block']): number | null {
  const { args } = block
  const open = CONTENT_FIELDS.find(key => args.has(key) && !args.complete(key))
  const completed = CONTENT_FIELDS.reduce((total, key) => key !== open && args.complete(key)
    ? total + (args.stringLength(key, { step: KILOBYTE }) ?? 0) : total, 0)
  if (open === undefined) {
    return CONTENT_FIELDS.some(key => args.has(key)) ? Math.ceil(completed / KILOBYTE) : null
  }
  const chars = completed + (args.stringLength(open, { step: KILOBYTE, offset: completed }) ?? 0)
  return Math.ceil(chars / KILOBYTE)
}

/**
 * Shows the path and decoded input size through preparation, execution, and
 * settlement, with the applied diff available once the call settles.
 */
export function FileMutationRow({
  callId, toolName, block, cwd, home, openFile, useContextMenu, sessionId, resolveFilePath, inspect, useDisclosure, t,
  useDiffPanel, openDiffPanel,
}: FileMutationRowProps) {
  const { getTriggerProps } = useContextMenu()
  const model = toolRowModel(toolName, block, cwd, home)
  const path = model.filePath
  const diff = diffCardModel(block)
  const diffPanel = useDiffPanel(available => available)
  const kilobytes = contentKilobytes(block)
  const size = kilobytes === null ? null : t('tool.preparing.content', { kilobytes })
  const fileTargetContextMenuProps = useCallback((target: string) => getTriggerProps(() => ({
    kind: 'file', value: { sessionId, path: resolveFilePath(target) },
  })), [getTriggerProps, resolveFilePath, sessionId])
  const openDiff = useCallback((diffPath: string, diffs: DiffHunk[]): void => {
    openDiffPanel(callId, diffPath, diffs)
  }, [callId, openDiffPanel])
  return (
    <ToolRow
      fileContextMenuProps={getTriggerProps(path === undefined ? undefined : () => ({
        kind: 'file', value: { sessionId, path: resolveFilePath(path) },
      }))}
      useDisclosure={useDisclosure}
      t={t}
      variant={model.variant}
      toolName={toolName}
      icon={FILE_MUTATION_ICON}
      title={t(model.titleKey)}
      summary={model.summary}
      summarySuffix={size !== null && model.summary !== '' ? size : undefined}
      output={model.output}
      errorSummary={model.errorSummary}
      diff={diff}
      onOpenDiff={diffPanel ? openDiff : undefined}
      state={model.state}
      filePath={model.filePath}
      fileTargets={model.fileTargets}
      fileTargetContextMenuProps={fileTargetContextMenuProps}
      onOpenFile={openFile}
      inspect={inspect}
    />
  )
}

/**
 * Register the diff panel tab type while the right Sidebar is composed, and bind
 * each Session's rows to it.
 * @param ctx - file-mutation plugin context.
 * @returns the rows' inject callback.
 */
function fileMutationInject(ctx: Context): (sessionId: SessionId) => FileMutationInjected {
  const diffPanel = createSnapshotStore(false)
  let open: ((key: string, content: DiffPanelContent) => void) | undefined
  ctx.inject(['sidebarRight', 'sidebarRightTabs', 'locale'], (scope) => {
    const t = scope.locale.bind(NS)
    scope.effect(() => scope.sidebarRightTabs.register({
      id: DIFF_PANEL_ID, kind: DIFF_PANEL_KIND, priority: 'builtin', title: () => t('diff.panelTitle'),
    }), 'ui-tool: diff panel type')
    scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register(
      { name: 'sidebar.right.pane.tab', key: DIFF_PANEL_ID, locale: NS }, DiffPanel))
    scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register(
      { name: 'sidebar.right.pane.tab.title', key: DIFF_PANEL_ID, locale: NS }, DiffPanelTitle))
    scope.effect(() => {
      open = (key, content) => { scope.sidebarRight.openContent(DIFF_PANEL_KIND, content, { key }) }
      diffPanel.set(true)
      return () => {
        open = undefined
        diffPanel.set(false)
      }
    }, 'ui-tool: diff panel opener')
  })
  const files = toolFileInject(ctx)
  return (sessionId) => {
    const { resolveFilePath } = files(sessionId)
    return {
      resolveFilePath,
      hooks: { diffPanel },
      openDiffPanel: (callId, path, diffs) => {
        open?.(JSON.stringify([sessionId, callId]), { path: resolveFilePath(path), diffs })
      },
    }
  }
}

/** Registers file-mutation conversation rows and their Sidebar diff panel. */
export const fileMutationToolview = {
  name: 'file-mutation-toolview',
  inject: ['slots', 'sessions'],
  apply(ctx: Context): void {
    const inject = fileMutationInject(ctx)
    ctx.slots.inject('tool.call.toolview', function* () {
      yield ctx.slots.register({ name: 'tool.call.toolview', key: 'apply_patch', locale: NS, inject }, FileMutationRow)
      yield ctx.slots.register({ name: 'tool.call.toolview', key: 'edit', locale: NS, inject }, FileMutationRow)
      yield ctx.slots.register({ name: 'tool.call.toolview', key: 'write', locale: NS, inject }, FileMutationRow)
    })
  },
}
