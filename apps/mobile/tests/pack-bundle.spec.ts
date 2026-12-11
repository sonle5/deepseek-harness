import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { archive, listFiles, tarHeader } from '../scripts/pack-bundle.ts'

// The app-side reader writes its unpacked copy through React Native; this
// suite loads that module only for its pure archive reader.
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

const { unpack } = await import('../src/bundle.ts')

/** A build shaped like the Vite output, in a temporary directory. */
function clientBuild(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-mobile-build-'))
  mkdirSync(join(root, 'assets'), { recursive: true })
  writeFileSync(join(root, 'index.html'), '<!doctype html><div id="root"></div>')
  writeFileSync(join(root, 'assets', 'index-abc.js'), 'export {}')
  return root
}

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

describe('pack-bundle and unpack', () => {
  let build: string
  beforeAll(() => { build = clientBuild() })
  afterAll(() => { rmSync(build, { recursive: true, force: true }) })

  it('lists a build deterministically', () => {
    expect(listFiles(build)).toEqual(['assets/index-abc.js', 'index.html'])
  })

  it('names archive entries with forward slashes whatever the host separator', () => {
    expect([...unpack(gzipSync(archive(build))).keys()].sort()).toEqual(['assets/index-abc.js', 'index.html'])
  })

  it('packs what the script writes and unpacks it under the build paths', () => {
    const output = join(build, 'out', 'web-bundle.tar.gz')
    const script = fileURLToPath(new URL('../scripts/pack-bundle.ts', import.meta.url))
    execFileSync(process.execPath, ['--import', 'tsx', script, build, output], { stdio: 'pipe' })
    const files = unpack(new Uint8Array(readFileSync(output)))
    expect([...files.keys()].sort()).toEqual(['assets/index-abc.js', 'index.html'])
    expect(new TextDecoder().decode(files.get('index.html'))).toContain('<div id="root"></div>')
  })

  it('rejects an archive without index.html', () => {
    const pages = mkdtempSync(join(tmpdir(), 'dsh-mobile-pages-'))
    try {
      writeFileSync(join(pages, 'index.html'), '<div id="root"></div>')
      rmSync(join(pages, 'index.html'))
      writeFileSync(join(pages, 'other.txt'), 'x')
      expect(() => unpack(gzipSync(archive(pages)))).toThrow(/no index\.html/)
    } finally {
      rmSync(pages, { recursive: true, force: true })
    }
  })
})
