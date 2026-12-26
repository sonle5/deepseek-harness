/**
 * One launching session of the app.
 *
 * The runtime resolves the deployment page from the build inputs and the
 * device credential, unpacks the bundled client, and prepares the origin the
 * page is served from. It stops at the document: rendering a page the client
 * can boot needs the Host's index injections, which `document.ts` explains and
 * the React Native adapter supplies in a follow-up change.
 */
import { loadBundle, type LoadedBundle } from './bundle.ts'
import { readCredential } from './credential.ts'
import { deploymentBaseUrl } from './page-url.ts'
import { transportSource } from './transport-source.ts'

/** What one launch resolved before the page document is rendered. */
export interface ShellRuntime {
  /** Deployment prefix the page resolves beneath. */
  readonly base: string
  /** The bundled client, answered for every page path the build contains. */
  readonly bundle: LoadedBundle
  /** Transport hook script the page must run before its bundle. */
  readonly transport: string
  /** The owner session the relay sends and the page never receives. */
  readonly credential: string
}

/**
 * Prepare one launch.
 * @param inputs - Gateway origin, deployment id, and the bundled client asset reader.
 * @returns The served page inputs and the credential its relay uses.
 * @throws When the device holds no credential, a build input is invalid, or the bundle cannot be read.
 */
export async function startRuntime(inputs: {
  readonly gatewayUrl: string | undefined
  readonly deploymentId: string | undefined
  readonly readAsset: () => Promise<Uint8Array>
}): Promise<ShellRuntime> {
  const credential = await readCredential()
  if (credential === null) throw /* plain-error: the launch screen prompts for sign-in with this message; the phone has no coded recovery path */ new Error('This device has no gateway credential. Sign in on this device first.')
  const base = deploymentBaseUrl({ gatewayUrl: inputs.gatewayUrl, deploymentId: inputs.deploymentId })
  const bundle = await loadBundle(inputs.readAsset, base)
  return { base, bundle, transport: transportSource(base), credential }
}
