/** Chat-only row visibility; durable events and trajectory inspection remain intact. */
import type { ChatNode } from './chat-nodes.ts'

/**
 * Context the harness adds to model history without a user or model action:
 * runtime, clock, and tmux-location snapshots, and the available-skill catalog.
 */
const AMBIENT_CONTEXT_SOURCES: ReadonlySet<string> = new Set(['runtime-context', 'time-context', 'tmux-context', 'skill-catalog'])

function isAmbientContext(source: unknown): boolean {
  if (typeof source !== 'object' || source === null) return false
  const kind = (source as { kind?: unknown }).kind
  return typeof kind === 'string' && AMBIENT_CONTEXT_SOURCES.has(kind)
}

/**
 * Exclude complete system prompts, ambient context (runtime, time, and tmux
 * snapshots and the skill catalog), permission commands, and normal Team
 * toggle receipts. Section-attributed in-history system prompt updates and
 * failed Team toggles remain visible.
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
    && (node.kind !== 'system-prompt' || node.data.message !== undefined)
}
