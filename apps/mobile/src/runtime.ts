/**
 * One launching session of the app: the deployment page the shell serves.
 *
 * The runtime resolves the deployment page from the build inputs and the
 * device credential, unpacks the bundled client, and renders the document the
 * WebView loads. The page's requests reach the gateway through the shell's
 * relay, never with the credential the runtime keeps in memory.
 */
import { loadBundle, type LoadedBundle } from './bundle.ts'
import { readCredential } from './credential.ts'
import { renderDocument } from './document.ts'
import { deploymentBaseUrl } from './page-url.ts'
import { transportSource } from './transport-source.ts'

/** The page one launch serves. */
export interface ShellRuntime {
  /** Deployment prefix the page resolves beneath. */
  readonly base: string
  /** The document the shell answers for the deployment page. */
  readonly document: string
  /** The bundled client, answered for every other page path. */
  readonly bundle: LoadedBundle
  /** The owner session the relay sends and the page never receives. */
  readonly credential: string
}

/**
 * Prepare one launch's page.
 * @param inputs - Gateway origin, deployment id, and the bundled client asset reader.
 * @returns The served page and the credential its relay uses.
 * @throws When the device holds no credential, a build input is invalid, or the bundle cannot be read.
 */
export async function startRuntime(inputs: {
  readonly gatewayUrl: string | undefined
  readonly deploymentId: string | undefined
  readonly readAsset: () => Promise<Uint8Array>
}): Promise<ShellRuntime> {
  const credential = await readCredential()
  if (credential === null) throw new Error('This device has no gateway credential. Sign in on this device first.')
  const base = deploymentBaseUrl({ gatewayUrl: inputs.gatewayUrl, deploymentId: inputs.deploymentId })
  const bundle = await loadBundle(inputs.readAsset, base)
  return { base, document: renderDocument(bundle.indexHtml, { transport: transportSource(base) }), bundle, credential }
}
