/** New Session run-location picker: run in the project directory, or in a new worktree on its own branch. */

import { useCallback, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular, IconGitBranchOutlineRegular, Menu, MenuItemButton, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { LOCAL_REF_PREFIX } from './branch-name.ts'
import type { NS } from './locales.ts'
import type { WorktreeSnapshot } from './source.ts'
import { optionOf } from './WorktreeToggle.tsx'
import css from './RunLocationPicker.module.css'

/** Business face of the run-location picker. */
export interface RunLocationPickerInjected {
  /** Worktree snapshot of the Session; the renderer binds it as `useWorktree`. */
  readonly hooks: { readonly worktree: HostObservable<WorktreeSnapshot> }
  /**
   * Request a worktree from the current branch, or from HEAD when it is detached.
   * @param from - full name of the current branch, or null for HEAD.
   * @returns whether the Host accepted the request.
   */
  readonly request: (from: string | null) => Promise<boolean>
  /**
   * Withdraw the open request.
   * @returns whether the Host accepted it.
   */
  readonly cancel: () => Promise<boolean>
}

/** Full props of the run-location picker. */
export type RunLocationPickerProps =
  PropsRuntime<'conversation.hero.runLocation'> & InjectFace<RunLocationPickerInjected> & PropsLocale<typeof NS>

/** Row ids of the picker. */
type Choice = 'local' | 'worktree'

/**
 * Render where the New Session runs. In a Git checkout whose Session can still
 * start in a worktree, a menu chooses **Local**, the project directory, or
 * **New worktree**, which the first message creates on a new branch; elsewhere
 * the owner's static run-location label. A blocked worktree row says why. The
 * choice shows at once and returns to the Host state when the Host refuses it.
 * @param props - the owner's label, worktree snapshot hook, request actions, and copy.
 * @returns the picker, or the static label.
 */
export function RunLocationPicker({ local, label, useWorktree, request, cancel, t }: RunLocationPickerProps): ReactNode {
  const state = useWorktree(snapshot => snapshot.state)
  const [pending, setPending] = useState<Choice | null>(null)
  const [open, setOpen] = useState(false)
  const option = optionOf(state)
  const chosen: Choice = pending ?? (state === null || state.worktree.request === null ? 'local' : 'worktree')
  const current = option?.current ?? null
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const toggleOpen = useCallback((): void => { setOpen(value => !value) }, [])
  const choose = useCallback((next: Choice): void => {
    setOpen(false)
    if (next === chosen) return
    setPending(next)
    const from = current === null ? null : `${LOCAL_REF_PREFIX}${current}`
    // The face reports its own failures; a rejection only returns the picker to the Host state.
    const settle = (): void => { setPending(null) }
    void (next === 'worktree' ? request(from) : cancel()).then(settle, settle)
  }, [cancel, chosen, current, request])
  const chooseLocal = useCallback((): void => { choose('local') }, [choose])
  const chooseWorktree = useCallback((): void => { choose('worktree') }, [choose])
  if (state === null || option === undefined) {
    return <span className={css.static} data-run-location={local ? 'local' : 'remote'}>{label}</span>
  }
  const held = state.worktree.creation !== null
  const blocked = option.blocker === null ? undefined : t(`worktree.blocked.${option.blocker}`)
  const text = t(chosen === 'worktree' ? 'worktree.label' : 'runLocation.local')
  const tip = chosen === 'worktree' ? t('worktree.hint') : t('runLocation.localTip')
  return (
    <Menu
      open={open}
      side="bottom"
      align="start"
      portal
      dense
      label={t('runLocation.menu')}
      className={css.anchor}
      onClose={closeMenu}
      anchor={
        <Tooltip label={tip} side="bottom" portal delayMs={500} maxWidth={320}>
          <button type="button" className={css.trigger} aria-haspopup="menu" aria-expanded={open}
            aria-label={t('runLocation.aria', { choice: text })} data-run-location={chosen}
            disabled={held || pending !== null} onClick={toggleOpen}>
            {chosen === 'worktree'
              ? <IconGitBranchOutlineRegular size={14} />
              : <IconFolderOpenOutlineRegular size={14} />}
            <span className={css.label}>{text}</span>
            <IconChevronDownOutlineRegular size={12} className={clsx(css.chevron, open && css.chevronOpen)} />
          </button>
        </Tooltip>
      }
    >
      <MenuItemButton icon={<IconFolderOpenOutlineRegular size={14} />} current={chosen === 'local'} onSelect={chooseLocal}>
        {t('runLocation.local')}
      </MenuItemButton>
      <MenuItemButton icon={<IconGitBranchOutlineRegular size={14} />} current={chosen === 'worktree'}
        disabled={blocked !== undefined && chosen !== 'worktree'} disabledReason={blocked} onSelect={chooseWorktree}>
        {t('worktree.label')}
      </MenuItemButton>
    </Menu>
  )
}
