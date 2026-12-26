/**
 * Session list lines of a Session that works in the worktree it started in: the worktree's branch with what it
 * started from, in the row's hover card, and the branch name in the row. The lines read the `sessionWorktree` value
 * of the Session list's stored summary, so a listed Session needs no stream and is not opened.
 */

import type { ReactNode } from 'react'
import { IconGitBranchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the ui-workspace SlotMap merge (the Session row seats).
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: pulls the `sessionWorktree` value into the Session list's summary values.
import type {} from '@deepseek-ai/dsh-experimental-worktree/types'
import { branchLabel } from './branch-name.ts'
import type { NS } from './locales.ts'
import css from './SessionListWorktree.module.css'

/** Full props of the hover card section. */
export type SessionHoverWorktreeProps = PropsRuntime<'sidebar.session.row.hover'> & PropsLocale<typeof NS>

/**
 * Render the worktree section of a Session's hover card: the worktree's branch, and the base it started from, or
 * the abbreviated commit when its request named no branch, as from a detached HEAD.
 * @param props - the row's Session, the Session list hook, and copy.
 * @returns the section, or nothing for a Session that does not work in the worktree it started in.
 */
export function SessionHoverWorktree({ sessionId, useSessions, t }: SessionHoverWorktreeProps): ReactNode {
  const worktree = useSessions(state => state.byId[sessionId]?.projectionValues?.sessionWorktree ?? null)
  if (worktree === null) return null
  const base = worktree.from === null ? worktree.baseCommit.slice(0, 7) : branchLabel(worktree.from)
  return (
    <div className={css.hoverItem} data-forge-session-hover-worktree="">
      <span className={css.hoverIcon} aria-hidden="true"><IconGitBranchOutlineRegular size={12} /></span>
      <span className={css.hoverBody}>
        <span className={css.hoverBranch}>{worktree.branch}</span>
        <span className={css.hoverNote}>{t('list.worktreeFrom', { base })}</span>
      </span>
    </div>
  )
}

/** Full props of the row marks. */
export type SessionRowWorktreeProps = PropsRuntime<'sidebar.session.row.trailing'> & PropsLocale<typeof NS>

/**
 * Render the worktree mark of a Session's row: a branch glyph and the branch name, clipped so the row title keeps
 * its room. The row's hover card names the base the branch started from.
 * @param props - the row's Session, the Session list hook, and copy.
 * @returns the mark, or nothing for a Session that does not work in the worktree it started in.
 */
export function SessionRowWorktree({ sessionId, useSessions, t }: SessionRowWorktreeProps): ReactNode {
  const worktree = useSessions(state => state.byId[sessionId]?.projectionValues?.sessionWorktree ?? null)
  if (worktree === null) return null
  return (
    <span className={css.row} role="img" aria-label={t('list.worktree', { branch: worktree.branch })} data-forge-row-worktree="">
      <IconGitBranchOutlineRegular size={13} />
      <span className={css.branch} aria-hidden="true">{worktree.branch}</span>
    </span>
  )
}
