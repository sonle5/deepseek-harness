import { describe, expect, it } from 'vitest'
import { deploymentBaseUrl, gatewayOrigin } from '../src/page-url.ts'

describe('deploymentBaseUrl', () => {
  it('builds the deployment prefix from the gateway origin', () => {
    expect(deploymentBaseUrl({ gatewayUrl: 'https://nexus.example.com/', deploymentId: 'deploy-1' }))
      .toBe('https://nexus.example.com/gateway/native/deploy-1/')
  })

  it('accepts a loopback gateway over http for development', () => {
    expect(deploymentBaseUrl({ gatewayUrl: 'http://127.0.0.1:3080', deploymentId: 'deploy-1' }))
      .toBe('http://127.0.0.1:3080/gateway/native/deploy-1/')
  })

  it('rejects a deployment id the gateway route cannot carry', () => {
    expect(() => deploymentBaseUrl({ gatewayUrl: 'https://nexus.example.com', deploymentId: 'Deploy_1' }))
      .toThrow(/not a deployment id/)
  })

  it('names the missing build input', () => {
    expect(() => deploymentBaseUrl({ gatewayUrl: undefined, deploymentId: 'deploy-1' })).toThrow(/EXPO_PUBLIC_GATEWAY_URL/)
    expect(() => deploymentBaseUrl({ gatewayUrl: 'https://nexus.example.com', deploymentId: undefined })).toThrow(/EXPO_PUBLIC_DEPLOYMENT_ID/)
  })
})

describe('gatewayOrigin', () => {
  it('rejects a plain-http gateway on the public internet', () => {
    expect(() => gatewayOrigin('http://nexus.example.com')).toThrow(/https origin/)
  })

  it('rejects a gateway URL with a path', () => {
    expect(() => gatewayOrigin('https://nexus.example.com/gateway')).toThrow(/origin without a path/)
  })
})
