/** Permanent-delete confirmation: names the Sessions, warns about running turns, and cannot be undone. */
import { useCallback, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  SessionDeleteConfirmInjected, SessionDeleteConfirmProps, SessionDeleteConfirmRequest,
} from '../contract/slots.ts'
import browserCss from '../rows/WorkspaceBrowser.module.css'

/**
 * Delete dialog (shell overlay): renders the pending request and its own
 * in-flight and failure state.
 * @param props - overlay locale, the pending-confirmation Hook, and the delete action.
 * @returns the dialog, or nothing while no confirmation is pending.
 */
export function SessionDeleteConfirmDialog({
  useDeleteRequest, settleSessionDelete, deleteSessions, t,
}: SessionDeleteConfirmProps) {
  const request = useDeleteRequest(pending => pending)
  if (request === null) return null
  return (
    <DeleteConfirmForm
      key={request.sessions.map(session => session.sessionId).join('\n')}
      request={request}
      deleteSessions={deleteSessions}
      onSettle={settleSessionDelete}
      t={t}
    />
  )
}

/** One request's dialog: in-flight and error state die with it. */
function DeleteConfirmForm({ request, deleteSessions, onSettle, t }: {
  request: SessionDeleteConfirmRequest
  deleteSessions: SessionDeleteConfirmInjected['deleteSessions']
  onSettle: () => void
  t: SessionDeleteConfirmProps['t']
}) {
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const only = request.sessions.length === 1 ? request.sessions[0] : undefined
  const stopsRunning = request.sessions.some(session => session.running)
  // Escape, the mask, and the header close button all reach this guard, so a
  // dismissal request cannot drop a request whose outcome is still unknown.
  const close = useCallback((): void => {
    if (deleting) return
    onSettle()
  }, [deleting, onSettle])
  const confirm = useCallback((): void => {
    setDeleting(true)
    setError(null)
    deleteSessions(request.sessions.map(session => session.sessionId)).then(() => {
      setDeleting(false)
      onSettle()
    }).catch((reason: unknown) => {
      setDeleting(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [deleteSessions, onSettle, request.sessions])
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={only === undefined ? t('delete.confirm.titleMany', { n: request.sessions.length }) : t('delete.confirm.title')}
      description={only === undefined
        ? t('delete.confirm.descMany', { n: request.sessions.length })
        : t('delete.confirm.desc', { title: only.displayTitle })}
      footer={(
        <>
          <Button variant="secondary" disabled={deleting} onClick={close}>{t('cancel')}</Button>
          <Button
            variant="outline"
            className={browserCss.deleteAction}
            disabled={deleting}
            onClick={confirm}
          >
            {t('delete.confirm.action')}
          </Button>
        </>
      )}
    >
      {only === undefined && (
        <ul className={browserCss.archiveActivity} aria-label={t('delete.confirm.list')}>
          {request.sessions.map(session => (
            <li key={session.sessionId}>
              {session.displayTitle}
              {session.running && <span className={browserCss.deleteStatus}> {t('delete.confirm.runningItem')}</span>}
            </li>
          ))}
        </ul>
      )}
      {stopsRunning && <div className={browserCss.renameError} role="alert">{t('delete.confirm.running')}</div>}
      {deleting && <div className={browserCss.deleteStatus} role="status">{t('delete.confirm.pending')}</div>}
      {error !== null && <div className={browserCss.renameError} role="alert">{error}</div>}
    </Modal>
  )
}
