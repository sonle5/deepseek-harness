/**
 * One launching session of the app.
 *
 * The runtime resolves the deployment page from the build inputs and the
 * device credential, unpacks the bundled client, fetches the Host-rendered page
 * for the owner Peer at the page URL, and adds the transport script. The
 * credential stays in this process: the page asks the carrier for every
 * deployment route, and the carrier attaches the credential.
 */
import { loadBundle, type LoadedBundle } from './bundle.ts'
import { readCredential } from './credential.ts'
import { renderDocument } from './document.ts'
import { pageUrl } from './page.ts'
import { deploymentBaseUrl } from './page-url.ts'
import { transportSource } from './transport-source.ts'

/** What one launch resolved. */
export interface ShellRuntime {
  /** Deployment prefix the page resolves beneath. */
  readonly base: string
  /** The bundled client, answered for every page path the build contains. */
  readonly bundle: LoadedBundle
  /** Transport hook script the page runs before its bundle. */
  readonly transport: string
  /** The page URL the WebView loads; every page route resolves beneath it. */
  readonly url: string
  /** The page document, rendered by the Host and carrying the transport script. */
  readonly document: string
  /** The owner session the carrier sends and the page never receives. */
  readonly credential: string
}

/** Everything a launch needs from the platform and the build. */
export interface RuntimeInputs {
  /** Gateway origin, such as `https://nexus.example.com`. */
  readonly gatewayUrl: string | undefined
  /** Deployment id the app opens. */
  readonly deploymentId: string | undefined
  /** Reads the bundled client archive. */
  readonly readAsset: () => Promise<Uint8Array>
  /**
   * Loads the page document the deployment renders for the owner Peer.
   * @param url - The page URL.
   * @param credential - Owner session for this launch.
   * @returns The page HTML.
   */
  readonly loadPage: (url: string, credential: string) => Promise<string>
}

/**
 * Prepare one launch.
 * @param inputs - Build inputs, the bundle reader, and the page transport.
 * @returns The rendered page, its exchange, and the credential they use.
 * @throws When the device holds no credential, a build input is invalid, the
 *   bundle cannot be read, or the deployment refuses the page.
 */
export async function startRuntime(inputs: RuntimeInputs): Promise<ShellRuntime> {
  const credential = await readCredential()
  if (credential === null) throw new Error('This device has no gateway credential. Sign in on this device first.')
  const base = deploymentBaseUrl({ gatewayUrl: inputs.gatewayUrl, deploymentId: inputs.deploymentId })
  const bundle = await loadBundle(inputs.readAsset, base)
  const transport = transportSource(base)
  const url = pageUrl({ base })
  const page = await inputs.loadPage(url, credential)
  return { base, bundle, transport, url, document: renderDocument(page, transport), credential }
}
