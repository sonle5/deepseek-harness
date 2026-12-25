/** Session header label of a Session that works in the worktree it created: its branch and the directory menu. */

import type { ReactNode } from 'react'
import { IconGitBranchOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// Type-only: pulls the `sessionWorktree` value into the Session list's summary values.
import type {} from '@deepseek-ai/dsh-experimental-worktree/types'
import type { NS } from './locales.ts'
import css from './WorktreeHeader.module.css'

/** Full props of the header label. */
export type WorktreeHeaderProps =
  PropsRuntime<'conversation.session.header.actions'> & PropsRenderFactories & PropsLocale<typeof NS>

/**
 * Render the branch of the worktree the Session works in, beside the Session
 * title. A context-menu gesture on the label and its More button open the
 * shared directory menu on the worktree, which offers Show in the file manager,
 * Copy path, and Remove worktree.
 * @param props - the Session, the Session list hook, menu bindings, and copy.
 * @returns the label, or nothing while the Session does not work in its created worktree.
 */
export function WorktreeHeader({ sessionId, useSessions, useContextMenu, renderFactorySlot, t }: WorktreeHeaderProps): ReactNode {
  const worktree = useSessions(state => state.byId[sessionId]?.projectionValues?.sessionWorktree ?? null)
  const { getTriggerProps } = useContextMenu()
  if (worktree === null) return null
  const target = { kind: 'directory' as const, value: { sessionId, path: worktree.path } }
  return (
    <span className={css.root} data-forge-header-worktree="">
      <Tooltip label={t('header.branch', { branch: worktree.branch, path: worktree.path })} side="bottom" portal delayMs={500} maxWidth={360}>
        <span className={css.label} {...getTriggerProps(target)}>
          <IconGitBranchOutlineRegular size={14} className={css.icon} />
          <span className={css.name}>{worktree.branch}</span>
        </span>
      </Tooltip>
      {renderFactorySlot('contextMenu.button', { target, label: t('header.actions'), size: 'sm' })}
    </span>
  )
}
