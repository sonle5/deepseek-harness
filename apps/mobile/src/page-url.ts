/**
 * The page URL of one deployment.
 *
 * The carrier serves the page at its own loopback origin. The page's document
 * base is the gateway's deployment prefix, `/gateway/native/<id>/`, so every
 * relative URL the client uses (`/api/…`, `/plugins/…`, `remote.mux`) names the
 * gateway route it needs, and the carrier forwards it with the credential.
 */

/** Build inputs naming the gateway and the deployment. */
export interface DeploymentInputs {
  /** Gateway origin, such as `https://nexus.example.com`. */
  readonly gatewayUrl: string | undefined
  /** Deployment id in the gateway registry. */
  readonly deploymentId: string | undefined
}

/**
 * Validate the gateway origin of one build.
 * @param gatewayUrl - Configured gateway origin.
 * @returns The normalized origin without a trailing slash.
 * @throws When the value is missing, is not an origin, or does not use https off loopback.
 */
export function gatewayOrigin(gatewayUrl: string | undefined): string {
  const value = gatewayUrl?.trim() ?? ''
  if (value === '') throw new Error('apps/mobile: EXPO_PUBLIC_GATEWAY_URL is required')
  const url = new URL(value)
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(`apps/mobile: EXPO_PUBLIC_GATEWAY_URL must be an https origin, got ${url.origin}`)
  }
  if (`${url.origin}/` !== `${value.replace(/\/+$/, '')}/`) {
    throw new Error(`apps/mobile: EXPO_PUBLIC_GATEWAY_URL must be an origin without a path, got ${value}`)
  }
  return url.origin
}

/**
 * The deployment prefix every page URL resolves beneath.
 * @param inputs - Gateway origin and deployment id from the build environment.
 * @returns The prefix ending in `/`.
 * @throws When an input is missing or invalid.
 */
export function deploymentBaseUrl(inputs: DeploymentInputs): string {
  const origin = gatewayOrigin(inputs.gatewayUrl)
  const deploymentId = inputs.deploymentId?.trim() ?? ''
  if (deploymentId === '') throw new Error('apps/mobile: EXPO_PUBLIC_DEPLOYMENT_ID is required')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(deploymentId)) {
    throw new Error(`apps/mobile: EXPO_PUBLIC_DEPLOYMENT_ID is not a deployment id: ${deploymentId}`)
  }
  return `${origin}/gateway/native/${deploymentId}/`
}
