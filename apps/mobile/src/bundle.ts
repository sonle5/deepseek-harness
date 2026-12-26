/**
 * The Web client bundled into the app.
 *
 * Each release ships the Vite build of `apps/web` as an Expo asset. The app
 * unpacks the asset into its document directory once per launch and answers
 * page requests from those files; a page path the build does not contain is a
 * gateway route.
 */
import { Directory, File, Paths } from 'expo-file-system'
import { gunzipSync } from 'fflate'
import type { PageFile, PageOrigin } from './shell.ts'

/** Content types of the files a Vite page build emits. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
}

/** Prefix `scripts/pack-bundle.ts` gives every archive entry. */
export const ARCHIVE_PREFIX = 'web/'

/** Bytes per tar header block; every entry is padded to the next block. */
const TAR_BLOCK = 512

/**
 * Content type of one bundle file.
 * @param path - Bundle-relative path, such as `assets/index-abc.js`.
 * @returns The type for its extension, defaulting to `application/octet-stream`.
 */
export function contentTypeOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot === -1 ? 'application/octet-stream' : CONTENT_TYPES[path.slice(dot).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Split a tar archive into its regular files.
 *
 * The build writes the archive itself (`scripts/pack-bundle.ts`), so the
 * reader covers exactly what that writer emits: ustar headers with a name no
 * longer than a hundred bytes, and no links or sparse files.
 * @param archive - An uncompressed tar archive.
 * @returns Every regular file by its archive-relative path.
 * @throws When a header is not a ustar header this reader accepts.
 */
export function readTar(archive: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>()
  const decoder = new TextDecoder()
  let offset = 0
  while (offset + TAR_BLOCK <= archive.byteLength) {
    const header = archive.subarray(offset, offset + TAR_BLOCK)
    if (header.every(byte => byte === 0)) break
    if (decoder.decode(header.subarray(257, 262)) !== 'ustar') throw /* plain-error: the archive comes from this app's pack-bundle script; a bad header is a build defect the launch screen reports as text */ new Error('apps/mobile: bundle archive is not ustar')
    const size = Number.parseInt(decoder.decode(header.subarray(124, 136)).replace(/\0.*$/u, '').trim(), 8)
    if (!Number.isSafeInteger(size) || size < 0) throw /* plain-error: a malformed entry size is a build defect in the app's own archive; the launch screen reports the message */ new Error('apps/mobile: bundle archive entry has no valid size')
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/u, '')
    const type = String.fromCharCode(header[156] ?? 0)
    const start = offset + TAR_BLOCK
    const end = start + size
    if (type === '0' || type === '') files.set(name, archive.subarray(start, end))
    offset = start + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
  }
  return files
}

/**
 * Unpack the bundle asset into the build it was packed from.
 *
 * The asset is the gzip of a tar archive whose entries carry
 * {@link ARCHIVE_PREFIX}; each entry keeps its build-relative path.
 * @param asset - The gzipped archive as shipped.
 * @returns Every file by build-relative path; a directory entry is skipped.
 * @throws When the archive is not gzip, or lacks `index.html`.
 */
export function unpack(asset: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>()
  for (const [name, body] of readTar(gunzipSync(asset))) {
    if (!name.startsWith(ARCHIVE_PREFIX)) continue
    files.set(name.slice(ARCHIVE_PREFIX.length), body)
  }
  if (!files.has('index.html')) throw /* plain-error: a bundle without index.html is a build defect; the launch screen reports the message */ new Error('apps/mobile: bundled client has no index.html')
  return files
}

/** The unpacked client build and the page origin that serves it. */
export interface LoadedBundle {
  /** The deployment prefix and the files under it. */
  readonly origin: PageOrigin
  /** The built `index.html`, from which the shell renders its document. */
  readonly indexHtml: string
}

/**
 * Unpack the bundled client from its asset.
 *
 * The unpacked copy is written under the app's document directory so a failed
 * launch leaves no partial directory behind for the next one: each launch
 * replaces the previous copy.
 * @param asset - The exported asset module for the bundle archive, resolved by the caller.
 * @param base - Deployment prefix ending in `/`.
 * @returns The page origin with every file present, and the built index.
 * @throws When the archive lacks `index.html`.
 */
export async function loadBundle(readAsset: () => Promise<Uint8Array>, base: string): Promise<LoadedBundle> {
  const files = unpack(await readAsset())
  const index = files.get('index.html')
  if (index === undefined) throw /* plain-error: unpack() above already rejected a bundle without index.html; this repeats the guarantee for the map lookup */ new Error('apps/mobile: bundled client has no index.html')
  const directory = new Directory(Paths.document, 'web')
  if (directory.exists) directory.delete()
  directory.create({ intermediates: true })
  const page: Map<string, PageFile> = new Map()
  for (const [name, body] of files) {
    const file = new File(directory, name)
    file.parentDirectory.create({ intermediates: true, idempotent: true })
    file.create({ overwrite: true })
    await file.write(body)
    page.set(`/${name}`, { contentType: contentTypeOf(name), body })
  }
  return { origin: { base, files: page }, indexHtml: new TextDecoder().decode(index) }
}
