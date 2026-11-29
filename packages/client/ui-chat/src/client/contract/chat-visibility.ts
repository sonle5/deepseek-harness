/** Chat-only row visibility; durable events and trajectory inspection remain intact. */
import type { ChatNode } from './chat-nodes.ts'

/** Ambient harness snapshots of runtime and clock state, added without a user action. */
const AMBIENT_CONTEXT_SOURCES: ReadonlySet<string> = new Set(['runtime-context', 'time-context'])

function isAmbientContext(source: unknown): boolean {
  if (typeof source !== 'object' || source === null) return false
  const kind = (source as { kind?: unknown }).kind
  return typeof kind === 'string' && AMBIENT_CONTEXT_SOURCES.has(kind)
}

/**
 * Exclude system prompts, runtime and time context snapshots, permission
 * commands, and normal Team toggle receipts. Failed Team toggles remain visible.
 * @param node - projected Chat node.
 * @returns whether the node contributes a visible Chat row.
 */
export function isVisibleChatNode(node: ChatNode): boolean {
  if (node.kind === 'command') {
    if (node.data.name === 'permission') return false
    if (node.data.name === 'team' && node.data.outcome?.kind !== 'error') {
      const selection = node.data.args?.trim()
      if (selection === 'on' || selection === 'off') return false
    }
  }
  if (node.kind === 'context' && isAmbientContext(node.data.source)) return false
  return node.visibility === 'visible'
    && node.kind !== 'system-prompt'
}
