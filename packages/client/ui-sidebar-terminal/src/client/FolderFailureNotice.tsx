/** Host refusal after the person picked a folder for a Session whose directory disappeared. */
import type { ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { FolderFailure } from './folder-failure-store.ts'

/** The plugin shows each refusal once and dismisses the notice when it fades. */
export interface FolderFailureNoticeInjected {
  /** Live refusal source; the renderer binds it to the `useFailure` hook. */
  readonly hooks: { readonly failure: ObservableSnapshot<FolderFailure | null> }
  readonly dismiss: () => void
}

/**
 * Show the latest refused directory choice as a transient warning.
 * @param props - the plugin-owned failure hook, its dismissal, and translated copy.
 * @returns the toast while a failure is current, otherwise nothing.
 */
export function FolderFailureNotice({
  useFailure, dismiss, t,
}: PropsRuntime<'shell.overlay'> & InjectFace<FolderFailureNoticeInjected> & PropsLocale<'sidebarTerminal'>): ReactNode {
  const failure = useFailure(value => value)
  return failure === null ? null : <Toast key={failure.seq} text={t('folderFailed', { message: failure.text })}
    icon={<IconWarningOutlineRegular />} onDone={dismiss} />
}
