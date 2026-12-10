import { describe, expect, it, vi } from 'vitest'
import { gzipSync } from 'node:zlib'
import { archive } from '../scripts/pack-bundle.ts'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

const page = '<!doctype html><html><head></head><body><div id="root"></div></body></html>'

/** The archive a release ships: the build's page, entry, and stylesheet. */
function bundle(): Uint8Array {
  const root = mkdtempSync(join(tmpdir(), 'dsh-mobile-runtime-'))
  try {
    mkdirSync(join(root, 'assets'), { recursive: true })
    writeFileSync(join(root, 'index.html'), page)
    writeFileSync(join(root, 'assets', 'index.js'), 'export {}')
    return gzipSync(archive(root))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('startRuntime', () => {
  it('loads the deployment page at the page URL and adds the transport', async () => {
    secureStore.value = 'secret'
    const loaded = bundle()
    const runtime = await startRuntime({
      gatewayUrl: 'https://gateway.example.com',
      deploymentId: 'deploy-1',
      readAsset: async () => loaded,
      loadPage: async (url, credential) => {
        expect(url).toBe('https://gateway.example.com/gateway/native/deploy-1/')
        expect(credential).toBe('secret')
        return page
      },
    })
    expect(runtime.url).toBe('https://gateway.example.com/gateway/native/deploy-1/')
    expect(runtime.document).toContain('<script data-dsh-mobile-transport>')
    expect(runtime.document).toContain('transport.streamBaseUrl = documentBase')
    expect(runtime.document).toContain('("https://gateway.example.com/gateway/native/deploy-1/")')
  })

  it('stops before the deployment when the device holds no credential', async () => {
    secureStore.value = null
    const loadPage = vi.fn()
    await expect(startRuntime({
      gatewayUrl: 'https://gateway.example.com',
      deploymentId: 'deploy-1',
      readAsset: async () => bundle(),
      loadPage,
    })).rejects.toThrow(/no gateway credential/)
    expect(loadPage).not.toHaveBeenCalled()
  })
})
