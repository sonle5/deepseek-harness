/**
 * Pack the built Web client for the app asset pipeline.
 *
 * Expo exports non-code assets beside the JavaScript bundle; the client is
 * thousands of files and a single archive keeps the export small and its URI
 * stable. The archive uses the common prefix `web/`, which the app unpacks into
 * its document directory at launch.
 *
 * Usage: `tsx scripts/pack-bundle.ts <dist-dir> <output.tar.gz>`
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

/** Write one POSIX ustar header for `name` with `size` bytes. */
export function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(512, 0)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header.write('0', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

/** Every file under `directory`, relative to it, in a stable order. */
export function listFiles(directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory).sort()) {
    const path = join(directory, entry)
    // Archive names are POSIX paths on every host: the reader and the app look up `/`-separated keys.
    if (statSync(path).isDirectory()) files.push(...listFiles(path).map(child => `${entry}/${child}`))
    else files.push(entry)
  }
  return files
}

/**
 * Build the tar archive.
 * @param directory - The client build directory.
 * @param prefix - Path prefix inside the archive.
 * @returns The uncompressed archive.
 * @throws When a path would not fit a ustar name field.
 */
export function archive(directory: string, prefix = 'web/'): Buffer {
  const blocks: Buffer[] = []
  for (const name of listFiles(directory)) {
    const path = `${prefix}${name}`
    if (Buffer.byteLength(path) > 100) throw new Error(`pack-bundle: archive path too long for ustar: ${path}`)
    const body = readFileSync(join(directory, name))
    blocks.push(tarHeader(path, body.byteLength), body, Buffer.alloc((512 - (body.byteLength % 512)) % 512, 0))
  }
  blocks.push(Buffer.alloc(1024, 0))
  return Buffer.concat(blocks)
}

const invokedDirectly = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]

if (invokedDirectly) {
  const [source, output] = process.argv.slice(2)
  if (source === undefined || output === undefined) throw new Error('usage: pack-bundle.ts <dist-dir> <output.tar.gz>')
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, gzipSync(archive(source), { level: 9 }))
  console.log(`apps/mobile: wrote ${output}`)
}
