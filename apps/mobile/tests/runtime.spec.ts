import { gzipSync } from 'node:zlib'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { archive } from '../scripts/pack-bundle.ts'

const secureStore = vi.hoisted(() => ({ value: 'secret' as string | null }))
vi.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after-first-unlock-this-device-only',
  getItemAsync: async () => secureStore.value,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}))
vi.mock('expo-file-system', () => ({
  Directory: class Directory {
    exists = false
    delete(): void {}
    create(): void {}
  },
  File: class File {
    parentDirectory = this
    create(): void {}
    async write(): Promise<void> {}
  },
  Paths: { document: '', cache: '' },
}))

const { startRuntime } = await import('../src/runtime.ts')

/** The pinned client a release ships: the build's page, entry and stylesheet. */
function bundle(): Uint8Array {
  const root = mkdtempSync(join(tmpdir(), 'dsh-mobile-runtime-'))
  try {
    mkdirSync(join(root, 'assets'), { recursive: true })
    writeFileSync(join(root, 'index.html'), '<!doctype html><html><head></head><body><div id="root"></div></body></html>')
    return gzipSync(archive(root))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('startRuntime', () => {
  it('renders the pinned page with the rows the deployment answers', async () => {
    secureStore.value = 'secret'
    const loaded = bundle()
    const runtime = await startRuntime({
      gatewayUrl: 'https://gateway.example.com',
      deploymentId: 'deploy-1',
      readAsset: async () => loaded,
      readInjections: async (url, credential) => {
        expect(url).toBe('https://gateway.example.com/gateway/native/deploy-1/api/shell/injections')
        expect(credential).toBe('secret')
        return JSON.stringify({ injections: [{ kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } }] })
      },
    })
    expect(runtime.document).toContain('globalThis["__DSH_BOOT__"] = {"rev":"1"};')
    expect(runtime.document).toContain('gateway/native/deploy-1/')
  })

  it('applies the rows a real deployment contributes, including its script and preload rows', async () => {
    secureStore.value = 'secret'
    const checked: string[] = []
    const runtime = await startRuntime({
      gatewayUrl: 'https://gateway.example.com',
      deploymentId: 'deploy-1',
      readAsset: async () => bundle(),
      readInjections: async () => JSON.stringify({ injections: [
        { kind: 'script', placement: 'head', text: 'globalThis.__MODULE_LOADER_BOOT__ = true;' },
        { kind: 'script-preload', src: 'plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=1' },
        { kind: 'script-src', placement: 'head', src: 'plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=1' },
        { kind: 'global', name: '__DSH_BOOT__', value: { rev: '1' } },
      ] })
      ,
      checkScript: async (url) => { checked.push(url) },
    })
    expect(checked).toEqual(['https://gateway.example.com/gateway/native/deploy-1/plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=1'])
    expect(runtime.document).toContain('__DSH_BOOT_READY__')
    expect(runtime.document).toContain('<link rel="preload" as="script" href="plugins/??@deepseek-ai/dsh-client-modules/client.js&amp;rev=1">')
  })

  it('stops before the deployment when the device holds no credential', async () => {
    secureStore.value = null
    const readInjections = vi.fn()
    await expect(startRuntime({
      gatewayUrl: 'https://gateway.example.com',
      deploymentId: 'deploy-1',
      readAsset: async () => bundle(),
      readInjections,
    })).rejects.toThrow(/no gateway credential/)
    expect(readInjections).not.toHaveBeenCalled()
  })
})
