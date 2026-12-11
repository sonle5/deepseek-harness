import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asset } from 'expo-asset'

/** What the app's loader passes to `Asset.fromModule`: a module id or a virtual asset module. */
type AssetReference = Parameters<typeof Asset.fromModule>[0]

/** The asset each test hands back, with the number of downloads it saw. */
const state = vi.hoisted(() => ({
  localUri: null as string | null,
  downloads: 0,
  module: undefined as AssetReference | undefined,
}))

vi.mock('expo-asset', () => ({
  Asset: {
    fromModule(module: AssetReference) {
      state.module = module
      const asset = {
        uri: 'https://example.invalid/web-bundle.tar.gz',
        get localUri() { return state.localUri },
        async downloadAsync() {
          state.downloads += 1
          state.localUri = '/tmp/web-bundle.tar.gz'
          return asset
        },
      }
      return asset
    },
  },
}))

const { readAssetBytes } = await import('../src/asset.ts')

beforeEach(() => {
  state.localUri = null
  state.downloads = 0
  state.module = undefined
})

describe('readAssetBytes', () => {
  it('downloads the asset when it has no local file yet', async () => {
    const bytes = await readAssetBytes(7, async uri => new TextEncoder().encode(uri))
    expect(state.module).toBe(7)
    expect(state.downloads).toBe(1)
    expect(new TextDecoder().decode(bytes)).toBe('/tmp/web-bundle.tar.gz')
  })

  it('reads an already downloaded asset without downloading again', async () => {
    state.localUri = '/tmp/web-bundle.tar.gz'
    const bytes = await readAssetBytes(7, async () => new Uint8Array([1, 2]))
    expect(state.downloads).toBe(0)
    expect([...bytes]).toEqual([1, 2])
  })

  it('fails loudly when Expo cannot resolve a local file', async () => {
    vi.spyOn(globalThis, 'fetch')
    const { Asset } = await import('expo-asset')
    const failed = { uri: 'https://example.invalid/x', localUri: null, downloadAsync: async () => failed }
    vi.spyOn(Asset, 'fromModule').mockReturnValueOnce(failed as never)
    await expect(readAssetBytes(7, async () => new Uint8Array())).rejects.toThrow(/no local file/)
  })
})
