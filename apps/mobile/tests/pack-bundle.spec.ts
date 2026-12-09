import { describe, expect, it, vi } from 'vitest'

// The writer is pure Node; the app-side reader needs React Native, which this
// suite does not load, so the reader is exercised through the writer's bytes.
vi.mock('expo-file-system', () => ({
  Directory: class Directory { exists = false; delete(): void {}; create(): void {} },
  File: class File { parentDirectory = this; create(): void {}; write(): void {} },
  Paths: { document: '', cache: '' },
}))
vi.mock('fflate', () => ({ inflateSync: (bytes: Uint8Array) => bytes }))

const { readTar } = await import('../src/bundle.ts')
const { archive, listFiles, tarHeader } = await import('../scripts/pack-bundle.ts')

describe('tarHeader', () => {
  it('writes a ustar header whose checksum matches its bytes', () => {
    const header = tarHeader('web/index.html', 4)
    expect(header.byteLength).toBe(512)
    expect(header.subarray(257, 262).toString()).toBe('ustar')
    expect(header.subarray(124, 136).toString()).toMatch(/^00000000004\0$/)
    const stored = Number.parseInt(header.subarray(148, 155).toString().trim(), 8)
    const unsigned = Buffer.from(header)
    unsigned.fill(0x20, 148, 156)
    expect(unsigned.reduce((sum, byte) => sum + byte, 0)).toBe(stored)
  })
})

describe('archive', () => {
  it('lists the client build deterministically', () => {
    expect(listFiles(new URL('../assets', import.meta.url).pathname)).toEqual(['web-bundle.tar.gz'])
  })

  it('round-trips through the app reader', () => {
    const packed = archive(new URL('../assets', import.meta.url).pathname)
    expect([...readTar(packed).keys()]).toEqual(['web/web-bundle.tar.gz'])
    expect(readTar(packed).get('web/web-bundle.tar.gz')?.byteLength).toBeGreaterThan(0)
  })

  it('rejects a path a ustar name field cannot hold', () => {
    expect(() => archive(new URL('../assets', import.meta.url).pathname, 'x'.repeat(101))).toThrow(/too long/)
  })
})
