/** Session commands whose activation policy is explicit at each Remote method. */

import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { continuationProjectionDefinition, type ContinuationState } from './continuation.ts'
import { latestTurnProjectionDefinition, replaceableTurn, type LatestTurnState } from './latest-turn.ts'

import { modelAvailable } from './catalog.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent, ModelSelection as AgentModelSelection } from '@deepseek-ai/dsh-agent'
import { AttachmentError } from '@deepseek-ai/dsh-attachment'
import type {
  AttachmentAdmissionPart,
} from '@deepseek-ai/dsh-attachment'
import type { FileUploadReceiptId, StagedAttachment } from '@deepseek-ai/dsh-client-file-upload/types'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import {
  type ReasoningEffortId, createUserMessage, freezeMessage,
} from '@deepseek-ai/dsh-llm'
import type { MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type { SessionForkMeta } from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import { SessionTitleInvalidError } from '@deepseek-ai/dsh-session-title'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { WorkspaceActiveSessionError, type Workspace } from '@deepseek-ai/dsh-workspace'
import { WorkingDirectoryError } from '@deepseek-ai/dsh-working-directory'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
  ApiSessionPresetConflict,
  ApiSessionSubagentOwnership,
  apiSessionSubagentOwnershipError,
  hasApiSessionSubagentOwner,
  type ApiSessionCreated,
} from './agent.ts'
import { forkUnavailableMessage, resolveForkBoundary, type ForkCut } from './fork-cut.ts'
import type {
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionCreateRequest,
  SessionDeleteRequest,
  SessionDeleteValue,
  SessionCreateValue,
  SessionForkRequest,
  SessionForkValue,
  SessionMoveToWorkspaceRequest,
  SessionMoveToWorkspaceValue,
  SessionSetDirectoryRequest,
  SessionSetDirectoryValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionReplaceTurnRequest,
  SessionResumeQueueRequest,
  SessionResumeQueueValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
  SessionRequestId,
} from './types.ts'

type PromptContentCandidate =
  | SessionPromptRequest['content'][number]
  | Extract<SessionUpdateQueueRequest['action'], { readonly kind: 'edit' }>['content'][number]

/**
 * Whether prompt content carries non-whitespace text or an attachment.
 * @param content - submitted or edited prompt parts.
 * @returns whether any part supplies ordinary prompt content.
 */
export function hasPromptContent(content: readonly PromptContentCandidate[]): boolean {
  return content.some(part => part.type !== 'text' || part.text.trim().length > 0)
}

/** Work one fork caller runs on the unpublished child Agent during its setup. */
export type ForkSetupHook = (agentCtx: Context, agent: Agent) => void | Promise<void>

/** What one fork caller chooses for the source it inspected. */
export interface ForkPlan {
  /** The cut, resolved over the source's stored events. */
  readonly cut: ForkCut
  /** Child header fields that classify the child and name its source; omitted for an ordinary fork. */
  readonly meta?: Pick<SessionForkMeta, 'origin' | 'parentSession'>
  /** Runs first in the child's setup, before model selection is installed and the Agent preset mounts. */
  readonly beforePresetMount?: ForkSetupHook
  /** Runs last in the child's setup, after the Agent preset mounts. */
  readonly afterPresetMount?: ForkSetupHook
}

/**
 * Inspect the observed source and choose its fork. A refusal is thrown as the
 * `RemoteError` the caller reports; nothing is stored before the plan returns.
 */
export type ForkPlanner = (source: SessionObservation) => ForkPlan | Promise<ForkPlan>

/** Implements Session business commands delegated by the Session Controller Remote service. */
export class SessionCommandController {
  /** First-insertion facts cached per exact Session; the log remains the recovery source. */
  private readonly promptReceipts = new WeakMap<Session, {
    offset: SessionLogOffset
    messages: Set<MessageId>
    requests: Set<SessionRequestId>
  }>()

  private continuation!: ProjectionHandle<ContinuationState>
  private latestTurn!: ProjectionHandle<LatestTurnState>
  private readonly lifetime = new AbortController()

  /** Register complete-history empty-prompt and latest-Turn eligibility. @returns when command admission is ready. */
  async initialize(): Promise<void> {
    this.continuation = await this.ctx.sessionProjections.register(continuationProjectionDefinition)
    this.latestTurn = await this.ctx.sessionProjections.register(latestTurnProjectionDefinition)
  }

  /**
   * @param ctx - Host context carrying Agent, model, attachment, title, and Workspace services.
   * @param agents - sole owner of create, resume, and Agent composition.
   * @param defaultCwd - project directory used when create names neither a Workspace nor a cwd.
   */
  constructor(
    private readonly ctx: Context,
    private readonly agents: ApiSessionAgentController,
    private readonly defaultCwd: string,
  ) {
    ctx.effect(() => () => { this.lifetime.abort() }, 'sessionController.fork')
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named
   * blank Session while it is an unarchived member of the requested Workspace.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  async create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      throw new RemoteError('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both', {})
    }
    let workspace: Workspace | undefined
    if (request.workspaceId !== undefined) {
      workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
      if (workspace === undefined) {
        throw new RemoteError('workspace/not-found', `workspace "${request.workspaceId}" not found`, {
          workspaceId: request.workspaceId,
        })
      }
    }
    let cwd = request.cwd ?? this.defaultCwd
    if (workspace !== undefined) cwd = this.ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
    let created: ApiSessionCreated
    try {
      created = await this.agents.createSession({
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        cwd,
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        reusable: sessionId => !this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
          && (workspace === undefined || workspace.sessionIds.includes(sessionId)),
      })
    } catch (error) {
      this.rejectCreation(error)
    }
    const sessionId = created.agent.id
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(sessionId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${sessionId}" was created but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId, ...(created.agentPreset === undefined ? {} : { agentPreset: created.agentPreset }) }
  }

  /**
   * Validate and record one Session model selection; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection recorded for the Session, without waiting for default persistence.
   */
  async selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    const agent = await this.resolveAgent(request.sessionId)
    return this.agents.serializeImageAdmission(agent, async () => {
      try {
        await this.requireModel(request)
        const selected: AgentModelSelection = {
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: brandString<ReasoningEffortId>(request.reasoningEffort) }),
        }
        await this.ctx.llm.resolveCallConfig(selected)
        agent.model.select(selected)
        void this.ctx.agentDefaultModel.saveSelection(selected).catch((error: unknown) => {
          this.ctx.logger.warn(
            `session-controller: model selection changed for the Session but the default was not saved: ${String(error)}`,
          )
        })
        return { selected: { ...selected } }
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError(
          'session/model-unavailable',
          error instanceof Error ? error.message : String(error),
          { provider: request.provider, model: request.model },
        )
      }
    })
  }

  /**
   * Normalize and append a user-owned Session title.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  async rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    const agent = await this.resolveAgent(request.sessionId)
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined) {
      throw new RemoteError('gateway/internal', 'renaming is unavailable: this deployment mounts no session-title service', {})
    }
    try {
      const accepted = titles.rename(agent.session, request.title)
      return { title: accepted.title, seq: accepted.eventSeq }
    } catch (error) {
      if (error instanceof SessionTitleInvalidError) {
        throw new RemoteError('session/title-invalid', error.message, { sessionId: request.sessionId })
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to rename session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * Set one idle Session's working directory to an existing folder; later turns and
   * new terminals run there and the model receives the working-directory notice.
   * @param request - Session identity and the chosen existing directory.
   * @returns the canonical directory the Host committed.
   */
  async setDirectory(request: SessionSetDirectoryRequest): Promise<SessionSetDirectoryValue> {
    const { sessionId, path } = request
    const workingDirectory = this.ctx.get('workingDirectory')
    if (workingDirectory === undefined) {
      throw new RemoteError('gateway/internal', 'changing a session directory requires the working-directory service', {})
    }
    const agent = await this.resolveAgent(sessionId)
    const refuse = (reason: 'running' | 'missing-directory', message: string, cause?: unknown): RemoteError =>
      new RemoteError('session/directory-unavailable', message, { sessionId, reason }, cause === undefined ? undefined : { cause })
    if (agent.status === 'running') throw refuse('running', `session "${sessionId}" is running`)
    try {
      return { cwd: await agent.runMaintenance(signal => workingDirectory.set(agent, path, signal)) }
    } catch (error: unknown) {
      // Turn-driving or another maintenance task owns the Agent.
      if (!(error instanceof WorkingDirectoryError)) throw refuse('running', `session "${sessionId}" is busy: ${String(error)}`, error)
      if (error.code === 'WORKING_DIRECTORY_NOT_FOUND' || error.code === 'WORKING_DIRECTORY_INVALID') {
        throw refuse('missing-directory', error.message, error)
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to change the directory of session "${sessionId}": ${String(error)}`,
        {},
        { cause: error },
      )
    }
  }

  /**
   * Move one idle Session to another Workspace: the registry regroups it and
   * records the Workspace directory as its directory, then the Session's
   * working directory changes to that directory, so later turns run there and
   * the model receives the working-directory notice. Both steps run in one
   * Agent maintenance task, so no turn starts in between.
   * @param request - Session identity and the receiving Workspace.
   * @returns the receiving Workspace and the Session's resulting working directory.
   */
  async moveToWorkspace(request: SessionMoveToWorkspaceRequest): Promise<SessionMoveToWorkspaceValue> {
    const { sessionId, workspaceId } = request
    const workspace = this.ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined) {
      throw new RemoteError('workspace/not-found', `workspace "${workspaceId}" not found`, { workspaceId })
    }
    const workingDirectory = this.ctx.get('workingDirectory')
    if (workingDirectory === undefined) {
      throw new RemoteError('gateway/internal', 'moving a session requires the working-directory service', {})
    }
    const agent = await this.resolveAgent(sessionId)
    const refuse = (reason: 'running' | 'missing-directory', message: string, cause?: unknown): RemoteError =>
      new RemoteError('session/move-unavailable', message, { sessionId, reason }, cause === undefined ? undefined : { cause })
    if (agent.status === 'running') throw refuse('running', `session "${sessionId}" is running`)
    const directory = this.ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
    if ((await this.ctx.workspaceRegistry.environments.unavailable([{ kind: 'dir', path: directory }])).length > 0) {
      throw refuse('missing-directory', `the directory of workspace "${workspaceId}" does not exist: ${directory}`)
    }
    let moved: Promise<string>
    try {
      moved = agent.runMaintenance(async (signal) => {
        await this.ctx.workspaceRegistry.moveSession(sessionId, workspaceId)
        try {
          return await workingDirectory.set(agent, directory, signal)
        } catch (error: unknown) {
          // A failed directory change returns the grouping it already wrote, so a refusal leaves no durable move.
          try {
            await this.ctx.workspaceRegistry.undoMoveSession(sessionId)
          } catch (undo: unknown) {
            // The directory failure is the reported outcome; the grouping left behind is logged rather than hidden.
            this.ctx.logger.warn(`session "${sessionId}" stayed grouped after its working directory change failed: ${String(undo)}`)
          }
          throw error
        }
      })
    } catch (error: unknown) {
      // Turn-driving or another maintenance task owns the Agent.
      throw refuse('running', `session "${sessionId}" is busy: ${String(error)}`, error)
    }
    try {
      return { workspaceId, cwd: await moved }
    } catch (error: unknown) {
      if (error instanceof WorkspaceActiveSessionError) throw refuse('running', error.message, error)
      if (error instanceof WorkingDirectoryError && error.code === 'WORKING_DIRECTORY_NOT_FOUND') {
        throw refuse('missing-directory', error.message, error)
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to move session "${sessionId}" to workspace "${workspaceId}": ${String(error)}`,
        {},
        { cause: error },
      )
    }
  }

  /**
   * Permanently remove one Session: evict a live Agent and its Session, drop
   * the Workspace entries, remove the stored log, drop the projection-cache
   * record too so no copy of the conversation outlives the log, and announce
   * the removal so derived read models and clients drop the row. The stored
   * log goes last among live writers, so no live loop is ever left writing
   * into removed storage.
   * @param request - Session identity to remove.
   * @returns the removed Session id.
   */
  async deleteSession(request: SessionDeleteRequest): Promise<SessionDeleteValue> {
    const { sessionId } = request
    const persisted = this.ctx.get('sessionPersistence')
    if (persisted === undefined) throw new RemoteError('gateway/internal', 'deleting a session requires Session persistence', {})
    try {
      // Eviction stops the loop and releases the Session's write ownership.
      await this.ctx.agents.evict(sessionId)
      // A startup-owned Agent keeps its own teardown; delete refuses rather than
      // removing a log underneath a live writer.
      if (this.ctx.agents.get(sessionId) !== undefined) {
        throw new RemoteError('session/delete-unavailable', `session "${sessionId}" is still live`, { sessionId, reason: 'running' })
      }
      await this.ctx.workspaceRegistry.forgetSession(sessionId)
      // Reservations hold the Session's write ownership across the removal, so no
      // writer can reopen the log between eviction and deletion.
      const reservation = await persisted.reserveDeletion(sessionId)
      try {
        await reservation.delete()
      } finally {
        await reservation.release()
      }
      // Last, so a failed delete above keeps the row that still describes a stored log.
      await this.ctx.get('sessionProjectionCache')?.deletedSession(sessionId)
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError('session/delete-unavailable', `session "${sessionId}" could not be deleted`, { sessionId, reason: 'storage' }, { cause: error })
    }
    this.ctx.emit('api-session/deleted', sessionId)
    return { sessionId }
  }

  /**
   * Create a new ordinary Session from an exact event prefix. An explicit
   * `atSeq` is the inclusive cut; an omitted value selects the latest
   * completed-turn prefix. The cut is a stored event: the interrupted-turn
   * closers a cold read appends in memory are neither selected nor inherited.
   * An open cut receives synthetic fork closers. The child records no source.
   * @param request - source Session and optional exact event boundary.
   * @returns the new Session identity.
   */
  async fork(request: SessionForkRequest): Promise<SessionForkValue> {
    let cut: ForkCut
    try {
      cut = request.atSeq === undefined ? { kind: 'latest-completed-turn' } : { kind: 'exact', seq: SessionSeq(request.atSeq) }
    } catch {
      throw new RemoteError('gateway/bad-request', 'atSeq must be a non-negative safe integer', {})
    }
    if (request.allowMigration === false && this.ctx.sessions.get(request.sessionId) === undefined) {
      const stored = await this.ctx.get('sessionPersistence')?.stat(request.sessionId)
      if (stored?.formatStatus === 'migration-required' && this.ctx.sessions.get(request.sessionId) === undefined) {
        throw new RemoteError('session/migration-required', 'Open the source Session to complete migration before forking', {
          sessionId: request.sessionId,
        })
      }
    }
    return this.forkSession(request.sessionId, () => ({ cut }))
  }

  /**
   * Fork one Session into a live child: observe the source without resuming
   * it, let `plan` inspect it and choose the cut, resolve that cut over the
   * source's stored events, store the child through `ReadonlySessionData.fork`,
   * publish its Agent composed from the source's Agent preset, and attach it to
   * the Workspace the source belongs to. The source is never changed.
   * @param sessionId - source Session.
   * @param plan - inspects the observed source and returns the cut, child header fields, and setup hooks.
   * @returns the new Session identity.
   * @throws {RemoteError} `session/not-found`; whatever `plan` throws; `session/fork-unavailable` when no stored
   *   event satisfies the cut; the `agent-preset/*` refusal of the source's Agent preset, before any child is
   *   stored; `gateway/internal` when the source cannot be read, its Workspace cannot be resolved, or the child
   *   cannot be stored or published, in which case a stored child stays a complete stored Session; or
   *   `session/workspace-attach-failed`, carrying the child id, once the child is published.
   */
  async forkSession(sessionId: SessionId, plan: ForkPlanner): Promise<SessionForkValue> {
    let observed: SessionObservation
    try {
      observed = await this.ctx.sessionQuery.observeSession(sessionId)
    } catch (error) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
      }
      throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
    }
    using source = observed
    const chosen = await plan(source)
    let stored: readonly SessionEvent[]
    try {
      // A cold observation also holds the closers its read appended in memory; only stored events are fork points.
      stored = await source.data.readEvents(SessionLogOffset(0), source.persistedEventCount ?? SessionLogOffset(source.cursor + 1))
    } catch (error) {
      throw new RemoteError('gateway/internal', `fork source unavailable for session "${sessionId}": ${String(error)}`, {})
    }
    const boundary = resolveForkBoundary(stored, chosen.cut)
    if (boundary === undefined) {
      throw new RemoteError('session/fork-unavailable', forkUnavailableMessage(sessionId, stored, chosen.cut), { sessionId })
    }
    let workspace: Workspace | undefined
    try {
      workspace = await this.forkWorkspace(source.header)
    } catch (error) {
      throw new RemoteError('gateway/internal', `failed to resolve fork workspace for session "${sessionId}": ${String(error)}`, {})
    }
    // A moved source's Workspace validates its recorded directory, so the child starts there too.
    const sourceCwd = this.ctx.workspaceRegistry.relocatedPath(source.header.id) ?? source.header.cwd
    const childId = brandString<SessionId>(`session-${randomUUID()}`)
    const composition = await this.agents.composeAgent(this.agents.presetForObservation(source))
    try {
      const agents = this.ctx.agents
      const agentOptions = this.agents.agentOptions()
      const child = await source.data.fork(childId, {
        at: boundary,
        signal: this.lifetime.signal,
        meta: {
          ...chosen.meta,
          ...(sourceCwd === undefined ? {} : { cwd: sourceCwd }),
          ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
        },
      })
      await agents.createFromData(child, {
        agentOptions,
        setup: async (agentCtx, agent) => {
          await chosen.beforePresetMount?.(agentCtx, agent)
          await composition.setup(agentCtx, agent)
          await chosen.afterPresetMount?.(agentCtx, agent)
        },
      })
    } catch (error) {
      // TODO: once Sessions can be deleted, delete `childId` here when `createFromData` failed after `data.fork` stored it.
      throw new RemoteError('gateway/internal', `failed to fork session "${sessionId}": ${String(error)}`, {})
    }
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(childId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId: childId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId: childId }
  }

  /**
   * Admit one prompt after Agent and attachment validation; the Remote method
   * has already validated the content and built the durable message source.
   * @param request - Session identity, prompt content, and delivery mode.
   * @param source - caller metadata recorded on the accepted ordinary or retry user message.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  async prompt(request: SessionPromptRequest, source: MessageSource): Promise<SessionPromptValue> {
    const agent = await this.resolveAgent(request.sessionId)
    if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
    if (request.content.length === 0) {
      try {
        return await agent.runMaintenance(() => {
          const inbox = agent.inbox
          if (request.mode !== 'queue' || this.continuation.stateOf(agent.session).ending === null
            || inbox.nextTurn.length > 0 || inbox.nextStep.some(message => message.source.kind === 'user')) {
            throw new RemoteError('session/agent-busy', 'generation continuation is unavailable', { reason: 'NO_CONTINUABLE_FAILURE_OR_PENDING_INPUT' })
          }
          agent.followup(createUserMessage({ content: [], source }))
          return Promise.resolve({ accepted: true as const })
        })
      } catch (error: unknown) {
        if (remoteErrorOf(error) !== undefined) throw error
        const reason = String(error)
        throw new RemoteError('session/agent-busy', `generation continuation was not accepted: ${reason}`, { reason })
      }
    }
    const admission = resolvePromptFileReceipts(
      request.content,
      receiptId => this.ctx.fileUploads.resolve(agent, receiptId),
    )
    // Encoded images and image upload receipts both make an image prompt.
    const hasImage = admission.content.some(part => part.type === 'image')
    const admit = async (): Promise<SessionPromptValue> => {
      try {
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        if (hasImage) {
          const current = agent.model.current()
          if (current !== undefined) {
            const model = await this.ctx.llm.resolveModelInfo(current.provider, current.model)
            if (model.inputModalities !== undefined && !model.inputModalities.includes('image')) {
              throw new RemoteError(
                'session/attachment-invalid',
                `Model "${current.model}" does not support image input.`,
                { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
              )
            }
          }
        }
        const content = await this.ctx.attachments.admitPromptContent(admission.content)
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        const message: UserMessage = createUserMessage({ content, source })
        if (this.ctx.agents.get(agent.id) !== agent) {
          throw new RemoteError(
            'session/not-found',
            `session "${agent.id}" was disposed during prompt admission`,
            { sessionId: agent.id },
          )
        }
        using binding = this.ctx.fileUploads.bindPrompt(agent, admission.receiptIds, request.requestId)
        if (request.mode === 'steer') agent.steer(message)
        else agent.followup(message)
        binding.commit()
      } catch (error) {
        if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
        if (remoteErrorOf(error) !== undefined) throw error
        if (error instanceof AttachmentError) {
          throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
        }
        const reason = String(error)
        throw new RemoteError('session/agent-busy', `prompt rejected: ${reason}`, { reason })
      }
      return { accepted: true }
    }
    return hasImage ? this.agents.serializeImageAdmission(agent, admit) : admit()
  }

  /**
   * Withdraw the latest closed Turn and run its edited or original prompt in its
   * place. The rollback and the queued prompt commit inside one maintenance
   * window, so no other Turn starts between them; the queue is never changed.
   * @param request - Session, expected Turn, and edit or retry action.
   * @param source - caller metadata recorded on the replacement prompt.
   * @returns acknowledgement that the Agent accepted the replacement prompt.
   */
  async replaceTurn(request: SessionReplaceTurnRequest, source: MessageSource): Promise<SessionPromptValue> {
    const agent = await this.resolveAgent(request.sessionId)
    if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }
    const unavailable = (reason: string): RemoteError<'session/agent-busy'> =>
      new RemoteError('session/agent-busy', 'the latest turn cannot be replaced', { reason })
    try {
      return await agent.runMaintenance(() => {
        const inbox = agent.inbox
        if (inbox.nextTurn.length > 0 || inbox.nextStep.length > 0) throw unavailable('PENDING_INPUT')
        const turn = replaceableTurn(this.latestTurn.stateOf(agent.session))
        if (turn?.turn !== request.turn) throw unavailable('NOT_LATEST_REPLACEABLE_TURN')
        // An edit carries the new text as one leading block; attachments keep their order after it.
        const content = request.action.kind === 'retry'
          ? turn.prompt.content
          : [{ type: 'text' as const, text: request.action.text }, ...turn.prompt.content.filter(block => block.type !== 'text')]
        agent.session.append('turn/rollback', {
          turn: turn.turn,
          reason: request.action.kind,
          shadowedRange: { start: turn.start, end: turn.end },
          shadowedSeqs: turn.nodes.map(node => node.seq),
          shadowedTokenCount: turn.nodes.reduce((total, node) => total + node.tokens, 0),
        })
        agent.followup(createUserMessage({ content, source }))
        return Promise.resolve({ accepted: true as const })
      })
    } catch (error: unknown) {
      if (remoteErrorOf(error) !== undefined) throw error
      throw unavailable(String(error))
    }
  }

  /** Recover first input acceptance, including claimed or removed messages, from unseen log entries. */
  private hasPromptRequest(session: Session, requestId: SessionRequestId): boolean {
    let receipts = this.promptReceipts.get(session)
    if (receipts === undefined) {
      receipts = { offset: SessionLogOffset(0), messages: new Set(), requests: new Set() }
      this.promptReceipts.set(session, receipts)
    }
    if (receipts.offset !== session.seq) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing prompt retry history read, retained for acceptance recovery.
      for (const event of session.snapshotEvents(receipts.offset)) {
        if (event.type !== 'agent/inbox/spliced' && event.type !== 'user/message') continue
        const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : [event.data]
        for (const message of messages) {
          if (receipts.messages.has(message.id)) continue
          receipts.messages.add(message.id)
          // A copied input is not a new request in the child, even if later reinserted there.
          if (event.seq < session.inheritedEventCount) continue
          const source = message.source
          if ((source.kind === 'user' || source.kind === 'retry') && 'rpcId' in source) receipts.requests.add(source.rpcId)
        }
      }
      receipts.offset = session.seq
    }
    return receipts.requests.has(requestId)
  }

  private async requireModel(selection: Pick<AgentModelSelection, 'provider' | 'model'>): Promise<void> {
    if (!await modelAvailable(this.ctx, selection)) {
      throw new RemoteError('session/model-unavailable', 'Select an available model before sending a message.',
        { provider: selection.provider, model: selection.model })
    }
  }

  /**
   * Read one durable image using the supplied reference without consulting Session history.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  async attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    try {
      const stored = await this.ctx.attachments.readImage(request.attachment)
      return {
        attachment: stored.ref,
        data: Buffer.from(stored.data).toString('base64'),
      }
    } catch (error) {
      if (error instanceof AttachmentError) {
        throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/internal', 'Unable to read image attachment.', {})
    }
  }

  /**
   * Mutate one pending Inbox occurrence, restoring an ordinary cold Agent when needed.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  async updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    if (request.action.kind === 'edit') {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
      if (request.action.content.some(block => block.type !== 'text')) {
        throw new RemoteError(
          'session/attachment-invalid',
          'queue edits accept text content only',
          { reason: 'QUEUE_EDIT_NON_TEXT' },
        )
      }
      if (!hasPromptContent(request.action.content)) {
        throw new RemoteError(
          'gateway/bad-request',
          'queue edit content must include non-whitespace text',
          {},
        )
      }
    }
    let agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      const found = await this.agents.resolveAgent(request.sessionId)
      if ('error' in found) {
        if (found.error.code !== 'session/not-found') throw found.error
        throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
      }
      agent = found.agent
    }
    this.assertQueueMutable(agent, request.sessionId)
    const nextTurn = agent.inbox.nextTurn.find(message => message.id === request.itemId)
    const nextStep = agent.inbox.nextStep.find(message => message.id === request.itemId)
    const located = nextTurn === undefined
      ? nextStep === undefined ? undefined : { target: 'next-step' as const, message: nextStep }
      : { target: 'next-turn' as const, message: nextTurn }
    if (located === undefined) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    const { target, message } = located
    if (request.action.kind === 'steer' && (target !== 'next-turn' || agent.status !== 'running')) {
      throw new RemoteError('session/steer-unavailable', 'current turn no longer accepts steering', { itemId: request.itemId })
    }
    switch (request.action.kind) {
      case 'edit':
        agent.inbox.replace(request.itemId, freezeMessage<UserMessage>({
          ...message,
          content: [...request.action.content],
        }))
        break
      case 'remove': {
        agent.inbox.remove(request.itemId)
        const source = message.source
        if (source.kind === 'user' && 'rpcId' in source) {
          this.ctx.fileUploads.retirePrompt(agent, source.rpcId)
        }
        break
      }
      case 'steer':
        agent.inbox.remove(request.itemId)
        agent.steer(message)
        break
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        assertNever(request.action, 'queue action')
    }
    return { accepted: true }
  }

  /**
   * Wake an idle Agent to consume its already-pending inbox in original order,
   * restoring an ordinary cold Agent when needed.
   * @param request - Session whose pending inbox should resume.
   * @returns acknowledgement that queue resumption was admitted.
   */
  async resumeQueue(request: SessionResumeQueueRequest): Promise<SessionResumeQueueValue> {
    let agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      const found = await this.agents.resolveAgent(request.sessionId)
      if ('error' in found) throw found.error
      agent = found.agent
    }
    this.assertQueueMutable(agent, request.sessionId)
    agent.wake()
    return { accepted: true }
  }

  /** Enforce the queue-mutation ownership fence (ordinary sessions and live own-suffix continuable children). */
  private assertQueueMutable(agent: Agent, sessionId: SessionId): void {
    if (!hasApiSessionSubagentOwner(agent.session)) return
    const snapshot = this.ctx.sessionProjections.getProjections(agent.session, ['subagent'])
    // A stopped subagent unit fails the ownership check as its own fold did.
    if ('error' in snapshot) throw snapshot.error
    const identity = snapshot.values.subagent
    if (identity?.mode !== 'continuable' || !agent.session.isOwnSeq(identity.seq)) {
      throw apiSessionSubagentOwnershipError(sessionId)
    }
  }

  /**
   * Cancel one live ordinary Agent while retaining pending inbox work.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  cancel(request: SessionCancelRequest): SessionCancelValue {
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined) {
      throw new RemoteError(
        'session/not-found',
        `session "${request.sessionId}" not found (not attached)`,
        { sessionId: request.sessionId },
      )
    }
    if (hasApiSessionSubagentOwner(agent.session)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    return { accepted: true }
  }

  private async resolveAgent(sessionId: SessionId): Promise<Agent> {
    const found = await this.agents.resolveAgent(sessionId)
    if ('error' in found) throw found.error
    return found.agent
  }

  private rejectCreation(error: unknown): never {
    if (remoteErrorOf(error) !== undefined) throw error
    if (error instanceof ApiSessionPresetConflict) {
      throw new RemoteError('agent-preset/conflict', error.message, {
        sessionId: error.sessionId,
        requestedPreset: error.requestedPreset,
      })
    }
    if (error instanceof ApiSessionCwdConflict) {
      throw new RemoteError('session/conflict', error.message, {
        sessionId: error.sessionId,
        requestedCwd: error.requestedCwd,
        ...(error.existingCwd === undefined ? {} : { existingCwd: error.existingCwd }),
      })
    }
    if (error instanceof ApiSessionSubagentOwnership) {
      throw apiSessionSubagentOwnershipError(error.sessionId)
    }
    throw new RemoteError('gateway/internal', `failed to create session: ${String(error)}`, {})
  }

  private async forkWorkspace(source: SessionHeader): Promise<Workspace | undefined> {
    const workspaces = this.ctx.workspaceRegistry.list()
    const direct = workspaces.find(workspace => workspace.sessionIds.includes(source.id))
    // A subagent or side child that is not attached itself belongs with its creator's Workspace.
    if (direct !== undefined || source.parentSession === undefined) return direct
    const lineage = await this.ctx.sessionQuery.traceSession(source.id)
    for (const ancestor of lineage.ancestors) {
      const workspace = workspaces.find(candidate => candidate.sessionIds.includes(ancestor.header.id))
      if (workspace !== undefined) return workspace
    }
    return undefined
  }
}

/** Replace each file part with the file or image its staged receipt names. */
function resolvePromptFileReceipts(
  content: SessionPromptRequest['content'],
  staged: (receiptId: FileUploadReceiptId) => StagedAttachment | undefined,
): { readonly content: AttachmentAdmissionPart[]; readonly receiptIds: readonly FileUploadReceiptId[] } {
  const receiptIds = new Set<FileUploadReceiptId>()
  const resolved = content.map((part): AttachmentAdmissionPart => {
    if (part.type !== 'file') return part
    const attachment = staged(part.receiptId)
    if (attachment === undefined) {
      throw new RemoteError(
        'session/attachment-invalid',
        'File was not uploaded for this session.',
        { reason: 'FILE_NOT_STAGED' },
      )
    }
    receiptIds.add(part.receiptId)
    return attachment
  })
  return { content: resolved, receiptIds: [...receiptIds] }
}
