/** Shared projection of the live LLM registry into the browser model catalog. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { LlmProviderInfo, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-auxiliary-model'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { credentialRef, isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import type { Context } from '@deepseek-ai/cordis'
import type {
  ModelCatalog,
  ModelCatalogFailure,
  ModelReasoning,
} from './types.ts'

/**
 * Build the browser model catalog without requiring a Session.
 * @param ctx - Host context carrying the live LLM registry.
 * @returns the catalog with non-empty provider groups, unkeyed advertised providers, isolated failures and any active
 *   auxiliary tasks.
 */
async function buildModelCatalog(ctx: Context): Promise<ModelCatalog> {
  const defaultSelection = ctx.agentDefaultModel.currentSelection()
  const providers = ctx.llm.listProviders()
  const catalog = await Promise.all(providers.map(async (provider) => {
    try {
      const models = await ctx.llm.listModels(provider.id)
      const entries = await Promise.all(models.map(async (model) => {
        const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id)
        let reasoning: ModelReasoning | undefined
        if (resolved.reasoning !== undefined) {
          reasoning = {
            efforts: resolved.reasoning.efforts.map(effort => ({
              id: effort.id,
              name: effort.name,
              ...(effort.description === undefined ? {} : { description: effort.description }),
            })),
            ...(resolved.reasoning.defaultEffort === undefined
              ? {}
              : { defaultEffort: resolved.reasoning.defaultEffort }),
          }
        }
        return {
          id: model.id,
          name: model.name,
          ...(model.description === undefined ? {} : { description: model.description }),
          ...(reasoning === undefined ? {} : { reasoning }),
          ...(model.badge === undefined ? {} : { badge: model.badge }),
        }
      }))
      return {
        kind: 'group' as const,
        group: { id: provider.id, name: provider.name, models: entries },
      }
    } catch (error) {
      return {
        kind: 'failure' as const,
        failure: {
          id: provider.id,
          name: provider.name,
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }))
  const groups = catalog.flatMap(item => item.kind === 'group' ? [item.group] : [])
    .filter(group => group.models.length > 0)
  // A route is explained by a listed group or by a load failure; an empty group says nothing beyond "no models".
  const handled = new Set([
    ...groups.map(group => group.id),
    ...catalog.flatMap(item => item.kind === 'failure' ? [item.failure.id] : []),
  ])
  const failures = [
    ...catalog.flatMap(item => item.kind === 'failure' ? [item.failure] : []),
    ...await unkeyedProviders(ctx, handled),
  ]
  const auxiliary = ctx.get('auxiliaryModel')
  return {
    ...auxiliary === undefined ? {} : {
      auxiliarySlots: auxiliary.list(),
      auxiliaryAutomatic: auxiliary.previewAutomatic(new Map<string, readonly { id: string }[] | null>([
        ...catalog.map(item => item.kind === 'group'
          ? [item.group.id, item.group.models] as const
          : [item.failure.id, null] as const),
        ...failures.map(failure => [failure.id, null] as const),
      ])),
    },
    default: { ...defaultSelection },
    routableProviders: groups.map(group => group.id),
    groups,
    failures,
  }
}

/**
 * Report routes that could not be catalogued because their API-key reference has no stored value. An adapter whose
 * `listModels` returns nothing for a missing credential (llm-pi-ai) otherwise leaves no group and no failure, so this
 * is the only record of why a selector is empty. The account route authenticates another way and stays out.
 * @param ctx - Host context carrying the LLM registry, settings, and credentials services.
 * @param handled - route ids the catalog already recorded as a group or a load failure.
 * @returns one failure per unkeyed route, in registration order.
 */
async function unkeyedProviders(ctx: Context, handled: ReadonlySet<string>): Promise<ModelCatalogFailure[]> {
  const failures: ModelCatalogFailure[] = []
  for await (const { keyStored, route } of routeKeyReferences(ctx)) {
    // Only a registered route can advertise models, so only it can be the reason a selector is empty.
    if (route !== undefined && !keyStored && !handled.has(route.id)) {
      failures.push({ id: route.id, name: route.name, reason: 'missing-api-key' })
    }
  }
  return failures
}

/**
 * Visit every directory entry whose configured profile names an API-key reference, with the reference's stored state.
 * The account route and profiles that are not an object, or name no reference, have no key of this kind and are
 * never visited. An entry whose route is not registered still yields, with no route: a stored key there is still a
 * configured key, while the catalog has no models to report for it.
 * @param ctx - Host registry, settings, and credential services; a composition without settings or credentials visits
 *   nothing, because it has no key facts to report.
 * @returns the entries in directory order, each with its reference, stored-key state, and live route when registered.
 */
async function* routeKeyReferences(
  ctx: Context,
): AsyncGenerator<{ provider: string; ref: string; keyStored: boolean; route: LlmProviderInfo | undefined }> {
  const settings = ctx.get('settings')
  const credentials = ctx.get('credentials')
  if (settings === undefined || credentials === undefined) return
  const providers = new Map(ctx.llm.listProviders().map(provider => [provider.id, provider]))
  const namespaces = settings.describe({ redactSecrets: true })
  for (const provider of ctx.llm.listConfigurableProviders()) {
    if (provider.provider === 'deepseek-account') continue
    let profile: unknown = namespaces.find(namespace => namespace.ns === provider.settingsNs)?.value
    for (const key of provider.settingsPath) {
      profile = typeof profile === 'object' && profile !== null ? Reflect.get(profile, key) : undefined
    }
    if (typeof profile !== 'object' || profile === null) continue
    const ref: unknown = Reflect.get(profile, 'apiKeyEnv')
    if (typeof ref !== 'string' || !isCredentialRefName(ref)) continue
    yield {
      provider: provider.provider,
      ref,
      keyStored: (await credentials.describe(credentialRef(ref))).configured,
      route: providers.get(provider.provider),
    }
  }
}

/**
 * Check configured provider API-key references independently of model availability.
 * @param ctx - Host registry, settings, and credential services.
 * @returns whether any API-key provider has a configured credential.
 */
async function hasProviderApiKey(ctx: Context): Promise<boolean> {
  if (ctx.get('settings') === undefined || ctx.get('credentials') === undefined) {
    throw new RemoteError('models/provider-credentials-unavailable', 'provider credentials are unavailable', {})
  }
  for await (const { keyStored } of routeKeyReferences(ctx)) if (keyStored) return true
  return false
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host model catalog and default-selection commands. */
    modelController: ModelController
  }
}

/** Global model selection API over the LLM registry and the configured Agent default. */
export class ModelController extends TypertRemoteService {
  static inject = ['llm', 'agentDefaultModel']

  /** @param ctx - Host context containing the model and configuration services. */
  constructor(ctx: Context) {
    super(ctx, 'modelController', { namespace: 'models' })
  }

  /**
   * Make the default an account model after login when no provider API key is configured.
   * A saved default naming a listed account model is retained with its reasoning effort.
   * @returns after saving the first available model or retaining the existing default.
   */
  @Remote
  async initializeDefaultModel(): Promise<void> {
    const provider = 'deepseek-account'
    if (await hasProviderApiKey(this.ctx)) return
    const catalog = await buildModelCatalog(this.ctx)
    const models = catalog.groups.find(group => group.id === provider)?.models ?? []
    const model = models[0]
    if (model === undefined) throw new RemoteError('models/provider-models-unavailable',
      `provider "${provider}" has no available models`, { provider })
    const saved = this.ctx.agentDefaultModel.currentSelection()
    if (saved.provider === provider && models.some(listed => listed.id === saved.model)) return
    const selection = { provider, model: model.id,
      ...model.reasoning?.defaultEffort === undefined ? {}
        : { reasoningEffort: brandString<ReasoningEffortId>(model.reasoning.defaultEffort) },
    }
    await this.ctx.agentDefaultModel.saveSelection(selection)
  }

  /**
   * Describe every currently routable model for Host-generation selectors.
   * @returns the deployment default, routable provider IDs, models and failures by provider,
   * and active auxiliary tasks when the auxiliary model service is available.
   */
  @Remote
  catalog(): Promise<ModelCatalog> {
    return buildModelCatalog(this.ctx)
  }
}
