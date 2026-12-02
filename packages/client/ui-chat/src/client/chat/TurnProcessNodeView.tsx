import { memo } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChatNodeViewProps } from '../contract/slots.ts'
import { turnProcessAlwaysOpen } from '../contract/turn-process.ts'
import { formatRunDuration } from './message-chrome.ts'
import a11yCss from './accessibility.module.css'
import css from './TurnProcessNodeView.module.css'

/** Settled Turn duration and process disclosure above its content. */
export const TurnProcessNodeView = memo(function TurnProcessNodeView({
  node, turnProcess, t,
}: ChatNodeViewProps<'turn-process'>) {
  if (turnProcess === undefined) throw new Error('turn-process node requires Turn process owner state')
  const open = !turnProcess.foldable || turnProcess.open
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  if (turn?.status !== 'closed') return null
  const canCollapse = turnProcess.foldable && turnProcess.hasContent && !turnProcessAlwaysOpen(node)
  const reason = turn.end?.data.reason.kind
  const stopped = reason === 'aborted' || reason === 'interrupted'
  const counted = (count: number, one: 'message.turnProcess.failedToolCalls.one' | 'message.turnProcess.deniedToolCalls.one',
    other: 'message.turnProcess.failedToolCalls.other' | 'message.turnProcess.deniedToolCalls.other') => count === 0 ? ''
    : t(count === 1 ? one : other, { count })
  const failures = counted(node.data.failedToolCallCount,
    'message.turnProcess.failedToolCalls.one', 'message.turnProcess.failedToolCalls.other')
  const denials = counted(node.data.deniedToolCallCount,
    'message.turnProcess.deniedToolCalls.one', 'message.turnProcess.deniedToolCalls.other')
  // A refusal leaves the Turn short of its work, so a Turn that otherwise reads as completed keeps its
  // duration but leads with the stopped status.
  const refused = denials !== '' && reason !== undefined && reason !== 'error'
  const elapsedMs = turn.start === undefined || turn.end === undefined ? undefined
    : Math.max(1000, turn.end.time - turn.start.time)
  const duration = elapsedMs === undefined || stopped || reason === 'error' ? undefined
    : formatRunDuration(elapsedMs, t)
  // Other end reasons retain elapsed time; only stops and failure replace it.
  const label = stopped || refused ? t('message.stopped')
    : reason === 'error' ? t('message.turnProcess.failed')
      : duration === undefined ? t('message.turnProcess.worked')
        : t('message.turnProcess.took')
  const status = stopped || refused
    ? t('message.stopped')
    : reason === 'error' ? t('message.turnProcess.failed')
      : t('message.turnProcess.worked')
  const suffix = [failures, denials].filter(part => part !== '').join(t('message.turnProcess.separator'))
  const announcement = suffix === '' ? status : `${status}${t('message.turnProcess.separator')}${suffix}`
  return (
    <>
      <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
      <button
        type="button"
        className={css.root}
        data-open={open || undefined}
        data-turn-process={node.data.turn}
        data-turn-process-messages={node.data.messageCount}
        data-turn-process-tool-calls={node.data.toolCallCount}
        data-turn-process-subagents={node.data.subagentCount}
        data-turn-process-failed-tool-calls={node.data.failedToolCallCount}
        data-turn-process-denied-tool-calls={node.data.deniedToolCallCount}
        disabled={!canCollapse}
        aria-expanded={turnProcess.hasContent ? open : undefined}
        onClick={(event) => {
          event.currentTarget.focus()
          turnProcess.setOpen(!open)
        }}
      >
        <span className={css.label}>
          {label}
          {duration?.map((part, index) => (
            <span key={index} className={part.numeric ? css.durationNumber : undefined}>{part.text}</span>
          ))}
          {failures !== '' && <>{t('message.turnProcess.separator')}<span className={css.failures}>{failures}</span></>}
          {denials !== '' && <>{t('message.turnProcess.separator')}<span className={css.failures}>{denials}</span></>}
        </span>
        {canCollapse && <IconChevronDownOutlineRegular className={css.chevron} />}
      </button>
    </>
  )
})
