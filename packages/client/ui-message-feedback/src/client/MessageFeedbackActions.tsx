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
  IconDislikeFillRegular, IconDislikeOutlineRegular, IconLikeFillRegular, IconLikeOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { MessageFeedbackRating } from '@deepseek-ai/dsh-message-feedback/types'
import type { MessageFeedbackActionFailure, MessageFeedbackActionResult } from './controller.ts'
import type { MessageFeedbackActionProps } from './slots.ts'
import css from './MessageFeedbackActions.module.css'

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
  const rating = item?.rating
  const [pending, setPending] = useState(false)
  // A rating or load failure surfaces beside the rating buttons. The load
  // state is per Session, so a load failure belongs to this row only while
  // its own read failed; the other rows render nothing for it.
  const [failure, setFailure] = useState<MessageFeedbackActionFailure | null>(null)
  // The reason this row's own failed load published, while it is unread.
  const [loadFailure, setLoadFailure] = useState<string | null>(null)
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

  const retry = useCallback(() => {
    seeding.current = null
    setLoadFailure(null)
    void ensure().then((loaded) => {
      if (!alive.current) return
      if (!loaded.ok) setLoadFailure(loaded.view?.error ?? null)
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
      {failure === null && loadFailure !== null && <LoadFailure reason={loadFailure} onRetry={retry} t={t} />}
    </>
  )
}

/**
 * The notice for a load this row triggered, naming the reason that load
 * published and the recovery the person can take.
 * @param props - the published reason (empty when the failed load carried
 * none), the retry verb, and the locale seat.
 * @returns the notice beside the rating buttons.
 */
function LoadFailure({ reason, onRetry, t }: {
  reason: string
  onRetry: () => void
  t: MessageFeedbackActionProps['t']
}) {
  return (
    <>
      <span className={css.failure} role="status">
        {reason === '' ? t('error.load') : t('error.loadReason', { reason })}
      </span>
      <button type="button" className={css.retry} onClick={onRetry}>{t('error.retry')}</button>
    </>
  )
}
