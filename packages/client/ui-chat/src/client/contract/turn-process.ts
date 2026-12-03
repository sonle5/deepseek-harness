import type { TurnEndReason } from '@deepseek-ai/dsh-session/types'
import type { ChatNode } from './chat-nodes.ts'

/** Current process range and finalized answer boundary derived from one Turn. */
export interface TurnProcessSpec {
  readonly turn: number
  /** Stable control-node anchor source, including currently ineligible evidence. */
  readonly controlAnchorSeq: number
  readonly processStartSeq: number
  readonly answerAnchorSeq: number | null
  readonly answerStep: number | null
  readonly inlineReasoning: boolean
  /** Reply-bearing durable Assistant messages before the final answer. */
  readonly messageCount: number
  /** Durable non-subagent Tool calls recorded by this Turn. */
  readonly toolCallCount: number
  /** Tool calls whose configured name identifies a subagent delegation. */
  readonly subagentCount: number
  /** Recorded Tool results of this Turn that ran and failed, including sandbox denials. */
  readonly failedToolCallCount: number
  /** Recorded Tool calls of this Turn that the user or Auto review refused before they ran. */
  readonly deniedToolCallCount: number
}

/**
 * Compare immutable Turn-process specifications by their published fields.
 * @param left - previous specification.
 * @param right - next specification.
 * @returns whether both values describe the same process presentation.
 */
export function sameTurnProcessSpec(left: TurnProcessSpec, right: TurnProcessSpec): boolean {
  return left.turn === right.turn
    && left.controlAnchorSeq === right.controlAnchorSeq
    && left.processStartSeq === right.processStartSeq
    && left.answerAnchorSeq === right.answerAnchorSeq
    && left.answerStep === right.answerStep
    && left.inlineReasoning === right.inlineReasoning
    && left.messageCount === right.messageCount
    && left.toolCallCount === right.toolCallCount
    && left.subagentCount === right.subagentCount
    && left.failedToolCallCount === right.failedToolCallCount
    && left.deniedToolCallCount === right.deniedToolCallCount
}

/**
 * Recorded error codes of Tool results that neither ran nor failed: a cancelled or aborted call, a
 * user stop that overtakes dispatch, an unresolved fork boundary placeholder, and a question the
 * user cancelled or a stop interrupted. Such a result keeps its existing row and is never counted.
 */
const CANCELLED_CODES: ReadonlySet<string> = new Set([
  'interrupted', 'ABORTED', 'ABORTED_BEFORE_DISPATCH', 'TOOL_NOT_STARTED', 'TOOL_OUTCOME_UNKNOWN',
  'ASK_CANCELLED', 'ASK_ABORTED',
])

/**
 * Recorded error codes of Tool calls that were refused before they ran: the user rejected the call
 * or the approval, or Auto review denied it. The row shows the denial, and the Turn reports it as
 * denied rather than failed.
 */
const DENIED_CODES: ReadonlySet<string> = new Set([
  'APPROVAL_REJECTED', 'APPROVAL_CANCELLED', 'AUTO_REVIEW_DENIED',
])

/** How a Turn's Tool results classify for its process control. */
export type ToolResultOutcome = 'failed' | 'denied' | 'cancelled'

/**
 * Classify one Tool result. A sandbox denial, tool exception, or fetch error failed. A call the user
 * or Auto review refused was denied. Cancelled work, and every result of a Turn that ended stopped
 * or forked, neither ran nor failed.
 * @param isError - whether the result is marked as an error.
 * @param code - structured error code, when recorded.
 * @param turnEnd - how the owning Turn ended, when it has ended.
 * @returns the outcome, or undefined for a result that ran without error.
 */
export function toolResultOutcome(
  isError: boolean | undefined,
  code: string | undefined,
  turnEnd: TurnEndReason | undefined,
): ToolResultOutcome | undefined {
  if (isError !== true) return undefined
  if (code !== undefined && CANCELLED_CODES.has(code)) return 'cancelled'
  if (turnEnd?.kind === 'aborted' || turnEnd?.kind === 'interrupted' || turnEnd?.kind === 'forked') return 'cancelled'
  return code !== undefined && DENIED_CODES.has(code) ? 'denied' : 'failed'
}

/**
 * Recognize a Tool result that ran and failed, such as a sandbox denial, a tool exception, or a web
 * fetch error.
 * @param isError - whether the result is marked as an error.
 * @param code - structured error code, when recorded.
 * @param turnEnd - how the owning Turn ended, when it has ended.
 * @returns whether the result counts as a failed Tool call.
 */
export function isFailedToolResult(
  isError: boolean | undefined,
  code: string | undefined,
  turnEnd: TurnEndReason | undefined,
): boolean {
  return toolResultOutcome(isError, code, turnEnd) === 'failed'
}

/**
 * Keep a failed or refused Tool row outside whole-Turn folding, so a settled Turn never hides it.
 * @param outcome - the result's outcome.
 * @returns whether the row stands at group-tree position `turn`.
 */
export function toolResultOutsideFold(outcome: ToolResultOutcome | undefined): boolean {
  return outcome === 'failed' || outcome === 'denied'
}

/**
 * Recognize the shipped subagent delegation name and its configured variants.
 * Control tools use distinct names such as `send_message` and `list_agents`.
 * @param name - durable Tool-call name.
 * @returns whether the call creates or forks a subagent.
 */
export function isSubagentDelegationTool(name: string): boolean {
  return name === 'subagent' || name.startsWith('subagent_')
}

/**
 * Keep live, stopped, and failed Turns open.
 * @param node - Node carrying the owning Turn.
 * @returns whether whole-Turn collapse is unavailable.
 */
export function turnProcessAlwaysOpen(node: ChatNode | undefined): boolean {
  const location = node?.location
  if (location?.kind !== 'turn' && location?.kind !== 'step') return false
  const reason = location.turn.end?.data.reason.kind
  return location.turn.status === 'open' || reason === 'aborted' || reason === 'interrupted' || reason === 'error'
}
