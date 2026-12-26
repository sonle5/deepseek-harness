/** Confirmation of removing the worktree a Session works in, which outlives the menu that opened it. */

import clsx from 'clsx'
import { useCallback, useState, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { NS } from './locales.ts'
import css from './RemoveWorktreeConfirmation.module.css'

/** The worktree a removal was requested for. */
export interface RemoveWorktreeRequest {
  readonly sessionId: SessionId
  readonly branch: string
  readonly path: string
}

/** Outcome of one removal attempt. */
export type RemoveWorktreeOutcome = 'removed' | 'dirty' | { readonly failed: string }

/** Business face of the confirmation. */
export interface RemoveWorktreeConfirmationInjected {
  /** The open request; the renderer binds it as `useRemoval`. */
  readonly hooks: { readonly removal: HostObservable<RemoveWorktreeRequest | null> }
  /**
   * Close the request of a Session.
   * @param sessionId - the Session the dialog was opened for.
   */
  readonly close: (sessionId: SessionId) => void
  /**
   * Remove the Session's worktree.
   * @param sessionId - the Session.
   * @param force - discard uncommitted changes and untracked files.
   * @returns the outcome; `dirty` when the worktree has uncommitted changes and `force` was not given.
   */
  readonly remove: (sessionId: SessionId, force: boolean) => Promise<RemoveWorktreeOutcome>
}

/** Full props of the confirmation. */
export type RemoveWorktreeConfirmationProps =
  PropsRuntime<'shell.overlay'> & InjectFace<RemoveWorktreeConfirmationInjected> & PropsLocale<typeof NS>

/**
 * Render the open removal request. Confirming moves the Session to the project
 * directory and deletes the worktree's directory; the branch stays. A worktree
 * with uncommitted changes or untracked files is kept, and the dialog then
 * warns that removing it anyway discards them.
 * @param props - the request observation, actions, and copy.
 * @returns the dialog, or nothing without a request.
 */
export function RemoveWorktreeConfirmation({ useRemoval, close, remove, t }: RemoveWorktreeConfirmationProps): ReactNode {
  const request = useRemoval(value => value)
  if (request === null) return null
  return <RemoveForm key={`${request.sessionId}\0${request.path}`} request={request} close={close} remove={remove} t={t} />
}

type FormState = { readonly kind: 'ready' | 'saving' | 'dirty' } | { readonly kind: 'failed'; readonly message: string }

function RemoveForm({ request, close, remove, t }: {
  readonly request: RemoveWorktreeRequest
  readonly close: RemoveWorktreeConfirmationInjected['close']
  readonly remove: RemoveWorktreeConfirmationInjected['remove']
  readonly t: RemoveWorktreeConfirmationProps['t']
}): ReactNode {
  const [state, setState] = useState<FormState>({ kind: 'ready' })
  const [force, setForce] = useState(false)
  const saving = state.kind === 'saving'
  const cancel = useCallback((): void => {
    if (!saving) close(request.sessionId)
  }, [close, request.sessionId, saving])
  const confirm = useCallback((): void => {
    const forced = force || state.kind === 'dirty'
    setForce(forced)
    setState({ kind: 'saving' })
    void remove(request.sessionId, forced).then((outcome) => {
      if (outcome === 'removed') close(request.sessionId)
      else setState(outcome === 'dirty' ? { kind: 'dirty' } : { kind: 'failed', message: outcome.failed })
    })
  }, [close, force, remove, request.sessionId, state.kind])
  const dirty = state.kind === 'dirty' || force
  return (
    <Modal open tone="warning" title={t('remove.title')} closeLabel={t('nameDialog.close')} onClose={cancel}
      className={clsx(css.dialog)} contentClassName={clsx(css.content)}
      footer={(
        <>
          <Button variant="secondary" disabled={saving} data-modal-autofocus onClick={cancel}>{t('remove.cancel')}</Button>
          <Button variant="primary" disabled={saving} onClick={confirm}>{t(dirty ? 'remove.force' : 'remove.confirm')}</Button>
        </>
      )}
    >
      <div className={css.copy} data-forge-remove-worktree="">
        <p>{t('remove.description', { branch: request.branch })}</p>
        <p className={css.path}>{request.path}</p>
        {dirty
          ? <p role="alert" className={css.warning}>{t('remove.dirty')}</p>
          : <p>{t('remove.uncommitted')}</p>}
      </div>
      {state.kind === 'failed' && <p role="alert" className={css.error}>{t('remove.failed', { message: state.message })}</p>}
    </Modal>
  )
}
