# Agent Note: Conversation-scoped approval grants

Status: implemented

English | [中文](2026-12-01-conversation-scoped-approval-grants.zh.md)

## Problem

[The approval seam](../../archived/feature/2026-07-06-approval-seam.md) granted only the request that asked. A Web user who allowed a Read Only Session to write in the workspace was asked again for every identical escalation, while Codex offers an answer for the rest of the conversation. The client card already supported a third action, but the seam had no answer that outlived one call.

## Decision

The seam adds one answerer decision, `allowed-session`, and an optional `grantKey` on `ApprovalRequest`. The asker owns the key: it names the exact action a later request must repeat to reuse the grant. A request without a key can only be allowed once, so `allowed-session` on it is reported as `allowed-once` and grants nothing.

`ApprovalOutcome`, the value callers receive, is unchanged. The service maps `allowed-session` to `allowed-once`, so no asker switch or wire protocol gains a value. `approval/decided` records the key as an optional `grant` field on the request the user answered and on each later request the grant allowed. The `approvalState` projection keeps the granted keys, so a restored Session keeps its grants. The `never` policy is checked first and still rejects a granted key; abort still cancels.

Askers choose keys narrowly:

- Sandbox escalation uses `sandbox-escalation:<tool>:<effective mode>-><requested mode>:<digest>`, offered by bash, pwsh, the filesystem tools and PTC programs. The digest is a SHA-256 of the call's arguments without `justification` and `description`, so the grant covers only the same command, file operation or program between the same modes. A tool-and-mode key would let one answer for one command allow every later command from that tool at the wider mode, including `danger-full-access`, which the card does not show. Plugin installation does not offer a grant, because those changes persist outside the Session.
- A `tools/pre-execute` `ask` uses the tool name and a SHA-256 digest of the exact arguments, so the grant covers only identical calls.

The Web card shows **Allow for this conversation** only for a request with a key. Enter keeps the one-time answer. The ACP bridge and SDK server still offer one-time choices.

## Alternatives considered

- **Add `allowed-session` to `ApprovalOutcome`.** Every asker, the SDK wire and the Python models would gain a value that means the same thing to them as `allowed-once`.
- **Let the answerer choose the scope.** A UI cannot tell which arguments make two requests the same action; only the asker can.
- **A persistent "Always allow" in this change.** It needs a grant store outside the Session, a Settings page to list and revoke grants, and a rule for which actions may be saved. The issue scopes it to where the policy layer can persist it, and the policy layer cannot yet.

## Consequences

- A Session grant cannot be revoked before the Session ends, other than by switching the Session to `never`.
- A fork or delegated child does not inherit grants unless its log replays the parent's `approval/decided` events.
- Persistent grants remain deferred; they would reuse the asker-owned key.
