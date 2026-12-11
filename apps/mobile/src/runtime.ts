/**
 * One launching session of the app.
 *
 * The runtime resolves the deployment from the build inputs and the device
 * credential, unpacks the pinned client, asks the deployment for the page's
 * boot rows for the owner Peer, and renders the pinned page with them. The
 * credential stays in this process: the page asks the relay for every
 * deployment route, and the relay attaches the credential.
 */
import { loadBundle, type LoadedBundle } from './bundle.ts'
import { readCredential } from './credential.ts'
import { renderDocument } from './document.ts'
import { PEER_INJECTIONS_ROUTE, readInjections } from './injections.ts'
import { deploymentBaseUrl } from './page-url.ts'
import { transportSource } from './transport-source.ts'

/** What one launch resolved. */
export interface ShellRuntime {
  /** Deployment prefix the page resolves beneath. */
  readonly base: string
  /** The pinned client, answered for every page path the build contains. */
  readonly bundle: LoadedBundle
  /** Transport hook script the page runs before its bundle. */
  readonly transport: string
  /** The page document: the pinned page with the Host's rows applied. */
  readonly document: string
  /** The owner session the relay sends and the page never receives. */
  readonly credential: string
}

/** Everything a launch needs from the platform and the build. */
export interface RuntimeInputs {
  /** Gateway origin, such as `https://nexus.example.com`. */
  readonly gatewayUrl: string | undefined
  /** Deployment id the app opens. */
  readonly deploymentId: string | undefined
  /** Reads the pinned client archive. */
  readonly readAsset: () => Promise<Uint8Array>
  /**
   * Reads the page's boot rows from the deployment as the owner.
   * @param url - The absolute injection endpoint URL beneath the deployment prefix.
   * @param credential - Owner session for this launch.
   * @returns The endpoint's reply body.
   */
  readonly readInjections: (url: string, credential: string) => Promise<string>
  /**
   * Confirms one script row the page loads is reachable.
   * @param url - The script's absolute URL beneath the deployment prefix.
   * @param credential - Owner session for this launch.
   * @returns Completion when the deployment would serve the script.
   */
  readonly checkScript?: (url: string, credential: string) => Promise<void>
}

/**
 * Prepare one launch.
 * @param inputs - Build inputs, the bundle reader, and the deployment transport.
 * @returns The rendered pinned page and the credential its relay uses.
 * @throws When the device holds no credential, a build input is invalid, the
 *   bundle cannot be read, or the deployment refuses the injection table.
 */
export async function startRuntime(inputs: RuntimeInputs): Promise<ShellRuntime> {
  const credential = await readCredential()
  if (credential === null) throw new Error('This device has no gateway credential. Sign in on this device first.')
  const base = deploymentBaseUrl({ gatewayUrl: inputs.gatewayUrl, deploymentId: inputs.deploymentId })
  const bundle = await loadBundle(inputs.readAsset, base)
  const rows = readInjections(await inputs.readInjections(new URL(PEER_INJECTIONS_ROUTE, base).toString(), credential))
  // Every script row loads through the Host's plugin route beside the page, as
  // a script element with a relative source would.
  for (const row of rows) {
    if (row.kind === 'script-src') await inputs.checkScript?.(new URL(row.src, base).toString(), credential)
  }
  const transport = transportSource(base)
  return { base, bundle, transport, document: renderDocument(bundle.indexHtml, { transport }, rows), credential }
}
