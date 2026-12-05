/** New Session run-location picker: run in the project directory, or in a new worktree on its own branch. */

import { useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular, Menu, MenuItemButton, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { LOCAL_REF_PREFIX } from '../branch-name.ts'
import type { NS } from './locales.ts'
import type { PanelSnapshot } from './source.ts'
import { optionOf } from './WorktreeToggle.tsx'
import css from './RunLocationPicker.module.css'

/** Business face of the run-location picker. */
export interface RunLocationPickerInjected {
  /** Panel snapshot of the Session; the renderer binds it as `usePanel`. */
  readonly hooks: { readonly panel: HostObservable<PanelSnapshot> }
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
 * @param props - the owner's label, panel snapshot hook, request actions, and copy.
 * @returns the picker, or the static label.
 */
export function RunLocationPicker({ local, label, usePanel, request, cancel, t }: RunLocationPickerProps): ReactNode {
  const state = usePanel(snapshot => snapshot.state)
  const [pending, setPending] = useState<Choice | null>(null)
  const [open, setOpen] = useState(false)
  const option = optionOf(state)
  if (state === null || option === undefined) {
    return <span className={css.static} data-run-location={local ? 'local' : 'remote'}>{label}</span>
  }
  const held = state.worktree.creation !== null
  const chosen: Choice = pending ?? (state.worktree.request === null ? 'local' : 'worktree')
  const blocked = option.blocker === null ? undefined : t(`worktree.blocked.${option.blocker}`)
  const choose = (next: Choice): void => {
    setOpen(false)
    if (next === chosen) return
    setPending(next)
    const from = option.current === null ? null : `${LOCAL_REF_PREFIX}${option.current}`
    // The face reports its own failures; a rejection only returns the picker to the Host state.
    const settle = (): void => { setPending(null) }
    void (next === 'worktree' ? request(from) : cancel()).then(settle, settle)
  }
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
      onClose={() => { setOpen(false) }}
      anchor={
        <Tooltip label={tip} side="bottom" portal delayMs={500} maxWidth={320}>
          <button type="button" className={css.trigger} aria-haspopup="menu" aria-expanded={open}
            aria-label={t('runLocation.aria', { choice: text })} data-run-location={chosen}
            disabled={held || pending !== null} onClick={() => { setOpen(value => !value) }}>
            {chosen === 'worktree' ? <IconBranchOutlineRegular size={14} /> : <IconFolderOpenOutlineRegular size={14} />}
            <span className={css.label}>{text}</span>
            <IconChevronDownOutlineRegular size={12} className={clsx(css.chevron, open && css.chevronOpen)} />
          </button>
        </Tooltip>
      }
    >
      <MenuItemButton icon={<IconFolderOpenOutlineRegular size={14} />} current={chosen === 'local'} onSelect={() => { choose('local') }}>
        {t('runLocation.local')}
      </MenuItemButton>
      <MenuItemButton icon={<IconBranchOutlineRegular size={14} />} current={chosen === 'worktree'}
        disabled={blocked !== undefined && chosen !== 'worktree'} disabledReason={blocked} onSelect={() => { choose('worktree') }}>
        {t('worktree.label')}
      </MenuItemButton>
    </Menu>
  )
}
