/**
 * Per-message feedback controls: the Like/Dislike pair inside the assistant
 * message's IconActions row, between copy and branch. Either rating opens the
 * Session's feedback dialog, whose submission records that judgment with its
 * category and text. Clicking the recorded rating retracts it. A recorded rating
 * shows the filled glyph so the signal survives a pointer leaving the row.
 * @module @deepseek-ai/dsh-client-ui-message-feedback/client/MessageFeedbackActions
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  IconDislikeFillRegular, IconDislikeOutlineRegular, IconLikeFillRegular, IconLikeOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MessageFeedbackRating } from '@deepseek-ai/dsh-message-feedback/types'
import type { MessageFeedbackActionFailure, MessageFeedbackActionResult } from './controller.ts'
import type { MessageFeedbackActionProps } from './slots.ts'
import css from './MessageFeedbackActions.module.css'

/** Longest run of the published reason rendered beside the rating buttons. */
const MAX_REASON_LENGTH = 120

/**
 * One message's feedback controls, rendered only while the current Peer may
 * record message feedback in this Session.
 * @param props - the owner's message identity, the injected verbs, the
 * shared feedback hook, and the Session access Hook.
 * @returns the rating buttons with any failure notice beside them, or nothing without access.
 */
export function MessageFeedbackActions(props: MessageFeedbackActionProps) {
  return props.useAccess('messageFeedback/put') ? <FeedbackRatingButtons {...props} /> : null
}

function FeedbackRatingButtons({
  messageId, ensure, current, retract, openDialog, useFeedback, t,
}: MessageFeedbackActionProps) {
  const item = useFeedback(view => view.items.get(messageId))
  // The Session's load state. A row never renders it directly; it only decides
  // whether this row's own failure is still current.
  const loadStatus = useFeedback(view => view.status)
  const rating = item?.rating
  const [pending, setPending] = useState(false)
  // A rating or load failure surfaces beside the rating buttons. The load
  // state is per Session, so a load failure belongs to this row only while
  // its own read failed; the other rows render nothing for it.
  const [failure, setFailure] = useState<MessageFeedbackActionFailure | null>(null)
  // The reason this row's own failed load published, while it is unread.
  const [loadFailure, setLoadFailure] = useState<string | null>(null)
  // A retry this row started is in flight.
  const [retrying, setRetrying] = useState(false)
  // The row's first read, shared through the Session's collapsing loader, so
  // hover, focus, and click all wait on the same one.
  const seeding = useRef<Promise<MessageFeedbackActionResult> | null>(null)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  // The controls mount for every settled message in the transcript, so the
  // Session's feedback is read once on first hover/focus rather than on mount.
  const read = useCallback((): Promise<MessageFeedbackActionResult> => {
    seeding.current ??= ensure()
    return seeding.current
  }, [ensure])

  // The decision waits for the read, so a click on a cold row still sees the
  // stored judgment; a failed read is reported on the row that asked for it.
  const settle = useCallback((next?: () => void) => {
    void read().then((loaded) => {
      if (!alive.current) return
      if (!loaded.ok) setLoadFailure(loaded.view?.error ?? null)
      next?.()
    })
  }, [read])

  const seed = useCallback(() => { settle() }, [settle])

  // The notice stays until the retried read settles, so pressing Retry keeps
  // the focused button mounted and shows that the read is running.
  const retry = useCallback(() => {
    seeding.current = null
    setRetrying(true)
    void ensure().then((loaded) => {
      if (!alive.current) return
      setRetrying(false)
      setLoadFailure(loaded.ok ? null : loaded.view?.error ?? null)
    })
  }, [ensure])

  // A recorded rating retracts on click; either unrecorded rating opens the
  // dialog and records only after submission.
  const choose = useCallback((nextRating: MessageFeedbackRating) => {
    setPending(true)
    setFailure(null)
    setLoadFailure(null)
    settle(() => {
      if (current(messageId)?.rating !== nextRating) {
        setPending(false)
        openDialog(messageId, nextRating)
        return
      }
      void retract(messageId, nextRating).then((result) => {
        if (!alive.current) return
        setPending(false)
        if (!result.ok) setFailure(result)
      })
    })
  }, [current, messageId, openDialog, retract, settle])

  const onLike = useCallback(() => { choose('positive') }, [choose])
  const onDislike = useCallback(() => { choose('negative') }, [choose])

  const likeLabel = rating === 'positive' ? t('action.likeActive') : t('action.like')
  const dislikeLabel = rating === 'negative' ? t('action.dislikeActive') : t('action.dislike')
  // This row's read and any retry publish `loading` first, and a later shared
  // load (another row's retry, a reconnect resync, the dialog's rate seed)
  // publishes `ready`; only the failed state keeps the notice.
  const showsLoadFailure = loadFailure !== null && loadStatus !== 'ready'

  return (
    <>
      <Tooltip label={likeLabel} side="bottom">
        <button
          type="button"
          className={css.action}
          aria-label={likeLabel}
          aria-pressed={rating === 'positive'}
          data-active={rating === 'positive' || undefined}
          disabled={pending}
          onFocus={seed}
          onPointerEnter={seed}
          onClick={onLike}
        >
          {rating === 'positive' ? <IconLikeFillRegular /> : <IconLikeOutlineRegular />}
        </button>
      </Tooltip>
      <Tooltip label={dislikeLabel} side="bottom">
        <button
          type="button"
          className={css.action}
          aria-label={dislikeLabel}
          aria-pressed={rating === 'negative'}
          data-active={rating === 'negative' || undefined}
          disabled={pending}
          onFocus={seed}
          onPointerEnter={seed}
          onClick={onDislike}
        >
          {rating === 'negative' ? <IconDislikeFillRegular /> : <IconDislikeOutlineRegular />}
        </button>
      </Tooltip>
      {failure !== null && (
        <span className={css.failure} role="status">
          {failure.error.code === 'version-conflict' ? t('error.conflict') : t('error.generic')}
        </span>
      )}
      {failure === null && showsLoadFailure && (
        <LoadFailure reason={loadFailure} retrying={retrying} onRetry={retry} t={t} />
      )}
    </>
  )
}

/**
 * Bound the published reason to one short line. Carrier failures carry arbitrary
 * Host text, which must not stretch the message's action strip.
 * @param reason - the reason the failed load published.
 * @returns the reason cut to {@link MAX_REASON_LENGTH} characters with an ellipsis.
 */
function boundReason(reason: string): string {
  const line = reason.replace(/\s+/gu, ' ').trim()
  return line.length > MAX_REASON_LENGTH ? `${line.slice(0, MAX_REASON_LENGTH).trimEnd()}…` : line
}

/**
 * The notice for a load this row triggered, naming the reason that load
 * published and the recovery the person can take.
 * @param props - the published reason (empty when the failed load carried
 * none), whether its retry is in flight, the retry verb, and the locale seat.
 * @returns the notice beside the rating buttons.
 */
function LoadFailure({ reason, retrying, onRetry, t }: {
  reason: string
  retrying: boolean
  onRetry: () => void
  t: MessageFeedbackActionProps['t']
}) {
  const bounded = boundReason(reason)
  return (
    <>
      <span className={css.failure} role="status">
        {bounded === '' ? t('error.load') : t('error.loadReason', { reason: bounded })}
      </span>
      <button type="button" className={css.retry} disabled={retrying} onClick={onRetry}>
        {retrying ? t('error.retrying') : t('error.retry')}
      </button>
    </>
  )
}
