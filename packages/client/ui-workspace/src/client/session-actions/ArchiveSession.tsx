/** Archive hover button and confirmation for stopping the Session’s running work. */
import { useCallback, useState } from 'react'
import type { SessionActivity } from '@deepseek-ai/dsh-api-workspace-controller/client'
// Type-only: the family keys each provider merges; a key this program did not compile takes the generic line.
import type {} from '@deepseek-ai/dsh-agent/types'
import type {} from '@deepseek-ai/dsh-jobs/view'
import type {} from '@deepseek-ai/dsh-schedule/client'
import type {} from '@deepseek-ai/dsh-subagent/client'
import {
  Button, IconArchiveOutlineRegular, IconUnarchiveOutlineRegular, Modal, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  ArchiveSessionInjected, SessionArchiveConfirmInjected, SessionArchiveConfirmProps, SessionArchiveConfirmRequest,
  SessionArchiveConfirmTarget, SessionRowActionProps,
} from '../contract/slots.ts'
import css from '../rows/Rows.module.css'
import browserCss from '../rows/WorkspaceBrowser.module.css'

/**
 * Hover button (order 100): archive, or restore an archived row. Absent while the Session's access
 * snapshot excludes that toggle.
 * @param props - owner share, the access Hook, and the archive share.
 * @returns the button, or nothing when the caller may not toggle this Session's archival.
 */
export function ArchiveSessionRowButton({
  sessionId, useArchived, useSessionAccess, archiveSession, unarchiveSession, t,
}: SessionRowActionProps<ArchiveSessionInjected>) {
  const archived = useArchived(set => set.has(sessionId))
  const allowed = useSessionAccess(sessionId, archived ? 'workspace/unarchiveSession' : 'workspace/archiveSession')
  if (!allowed) return null
  return (
    <Tooltip label={t(archived ? 'actions.unarchive' : 'actions.archive')} side="bottom" align="end" delayMs={500} portal>
      <button
        type="button"
        className={css.iconButton}
        aria-label={t(archived ? 'menu.unarchiveSession' : 'menu.archiveSession')}
        onClick={() => { (archived ? unarchiveSession : archiveSession)(sessionId) }}
      >
        {archived ? <IconUnarchiveOutlineRegular size={14} /> : <IconArchiveOutlineRegular size={14} />}
      </button>
    </Tooltip>
  )
}

/**
 * The `shell.overlay` entry: nothing while no confirmation is pending,
 * otherwise one dialog per request (keyed by its Sessions). Confirming asks
 * the Host to stop the listed work and archive; cancelling leaves the
 * Sessions running and visible. Several refused Sessions share one dialog
 * that lists each Session's work under its title.
 * @param props - the request hook, its settlement, the stop-and-archive hop, and the locale seat.
 * @returns the open dialog, or null.
 */
export function SessionArchiveConfirmDialog({
  useArchiveRequest, settleSessionArchive, stopAndArchiveSessions, t,
}: SessionArchiveConfirmProps) {
  const request = useArchiveRequest(pending => pending)
  if (request === null) return null
  return (
    <ArchiveConfirmForm
      key={request.sessions.map(session => session.sessionId).join('\n')}
      request={request}
      stopAndArchiveSessions={stopAndArchiveSessions}
      onSettle={settleSessionArchive}
      t={t}
    />
  )
}

/** One request's dialog: in-flight and error state die with it. */
function ArchiveConfirmForm({ request, stopAndArchiveSessions, onSettle, t }: {
  request: SessionArchiveConfirmRequest
  stopAndArchiveSessions: SessionArchiveConfirmInjected['stopAndArchiveSessions']
  onSettle: () => void
  t: SessionArchiveConfirmProps['t']
}) {
  const [archiving, setArchiving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const only = request.sessions.length === 1 ? request.sessions[0] : undefined
  const close = useCallback((): void => {
    if (archiving) return
    onSettle()
  }, [archiving, onSettle])
  const confirm = useCallback((): void => {
    setArchiving(true)
    setError(null)
    stopAndArchiveSessions(request.sessions.map(session => session.sessionId)).then(() => {
      setArchiving(false)
      onSettle()
    }).catch((reason: unknown) => {
      setArchiving(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [onSettle, request.sessions, stopAndArchiveSessions])
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={only === undefined ? t('archive.confirm.titleMany', { n: request.sessions.length }) : t('archive.confirm.title')}
      description={only === undefined
        ? t('archive.confirm.descMany', { n: request.sessions.length })
        : t('archive.confirm.desc', { title: only.displayTitle })}
      footer={(
        <>
          <Button variant="secondary" disabled={archiving} onClick={close}>{t('cancel')}</Button>
          <Button
            variant="outline"
            className={browserCss.deleteAction}
            disabled={archiving}
            onClick={confirm}
          >
            {t('archive.confirm.action')}
          </Button>
        </>
      )}
    >
      {only === undefined
        ? (
          <ul className={browserCss.archiveActivity} aria-label={t('archive.confirm.activity')}>
            {request.sessions.map(session => (
              <li key={session.sessionId}>
                {session.displayTitle}
                <ActivityList activity={session.activity} t={t} />
              </li>
            ))}
          </ul>
        )
        : <ActivityList activity={only.activity} label={t('archive.confirm.activity')} t={t} />}
      {archiving && <div className={browserCss.deleteStatus} role="status">{t('archive.confirm.pending')}</div>}
      {error !== null && <div className={browserCss.renameError} role="alert">{error}</div>}
    </Modal>
  )
}

/** One Session's running work, one line per family. */
function ActivityList({ activity, label, t }: {
  activity: SessionArchiveConfirmTarget['activity']
  label?: string
  t: SessionArchiveConfirmProps['t']
}) {
  return (
    <ul className={browserCss.archiveActivity} aria-label={label}>
      {activity.map((entry, index) => (
        <li key={`${entry.kind}-${String(index)}`}>{activityLine(entry, t)}</li>
      ))}
    </ul>
  )
}

/**
 * One family's line: its count and the items' labels (ids when a family
 * carries no label). A family this dictionary does not know — a provider
 * merged into the kind map — falls through to the generic line.
 */
function activityLine(entry: SessionActivity, t: SessionArchiveConfirmProps['t']): string {
  const items = entry.items ?? []
  const n = items.length
  const names = items.map(item => item.label ?? item.id).join(t('archive.confirm.listSeparator'))
  const plural = n === 1 ? 'one' : 'other'
  switch (entry.kind) {
    case 'turn': return t('archive.confirm.turn')
    case 'subagent': return t(`archive.confirm.subagents.${plural}`, { n, names })
    case 'job': return t(`archive.confirm.jobs.${plural}`, { n, names })
    case 'schedule': return t(`archive.confirm.schedules.${plural}`, { n, names })
    default: return t(`archive.confirm.other.${plural}`, { kind: entry.kind, n })
  }
}
