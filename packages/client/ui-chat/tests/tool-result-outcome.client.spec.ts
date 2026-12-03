import { describe, expect, it } from 'vitest'
import type { TurnEndReason } from '@deepseek-ai/dsh-session/types'
import { isFailedToolResult, toolResultOutcome, toolResultOutsideFold } from '../src/client/contract/turn-process.ts'

const STOPPED: TurnEndReason = { kind: 'aborted', reason: { kind: 'user' } }

describe('toolResultOutcome', () => {
  it('classifies a result that ran without error as no outcome', () => {
    expect(toolResultOutcome(false, undefined, { kind: 'completed' })).toBeUndefined()
    expect(toolResultOutcome(false, 'ABORTED', { kind: 'completed' })).toBeUndefined()
  })

  it('classifies cancelled work by its recorded code, whatever ended the Turn', () => {
    for (const code of [
      'interrupted', 'ABORTED', 'ABORTED_BEFORE_DISPATCH', 'TOOL_NOT_STARTED', 'TOOL_OUTCOME_UNKNOWN',
      'ASK_CANCELLED', 'ASK_ABORTED',
    ]) {
      expect(toolResultOutcome(true, code, { kind: 'completed' })).toBe('cancelled')
    }
  })

  it('classifies every result of a stopped or forked Turn as cancelled without a code', () => {
    expect(toolResultOutcome(true, undefined, STOPPED)).toBe('cancelled')
    expect(toolResultOutcome(true, 'FS_NOT_FOUND', STOPPED)).toBe('cancelled')
    expect(toolResultOutcome(true, undefined, { kind: 'interrupted' })).toBe('cancelled')
    expect(toolResultOutcome(true, 'CODE_RUN_FAILED', { kind: 'forked' })).toBe('cancelled')
  })

  it('classifies a refused call as denied', () => {
    for (const code of ['APPROVAL_REJECTED', 'APPROVAL_CANCELLED', 'AUTO_REVIEW_DENIED']) {
      expect(toolResultOutcome(true, code, { kind: 'completed' })).toBe('denied')
    }
  })

  it('classifies a result that ran and failed, including one with no recorded code', () => {
    expect(toolResultOutcome(true, 'FS_SANDBOX_DENIED', { kind: 'completed' })).toBe('failed')
    expect(toolResultOutcome(true, undefined, undefined)).toBe('failed')
    expect(toolResultOutcome(true, 'WEB_PROVIDER_ERROR', undefined)).toBe('failed')
  })
})

describe('isFailedToolResult', () => {
  it('agrees with the outcome it summarizes', () => {
    expect(isFailedToolResult(true, 'FS_SANDBOX_DENIED', { kind: 'completed' })).toBe(true)
    expect(isFailedToolResult(true, 'APPROVAL_REJECTED', { kind: 'completed' })).toBe(false)
    expect(isFailedToolResult(true, 'ABORTED', { kind: 'completed' })).toBe(false)
    expect(isFailedToolResult(false, undefined, { kind: 'completed' })).toBe(false)
  })
})

describe('toolResultOutsideFold', () => {
  it('keeps failed and refused rows outside whole-Turn folding, and nothing else', () => {
    expect(toolResultOutsideFold('failed')).toBe(true)
    expect(toolResultOutsideFold('denied')).toBe(true)
    expect(toolResultOutsideFold('cancelled')).toBe(false)
    expect(toolResultOutsideFold(undefined)).toBe(false)
  })
})
