/**
 * The bundled client archive as an Expo asset.
 *
 * Metro turns `require()` of a non-code file into a module id on native and a
 * virtual asset module on web; neither carries a file path. `expo-asset`
 * resolves either form to an `Asset` whose `localUri` names the file once it
 * is downloaded, which for a bundled asset is the app's own copy.
 */
import { Asset } from 'expo-asset'

/**
 * Read the bundled client archive.
 * @param module - The `require()` result for the archive.
 * @param read - Reads a file by URI.
 * @returns The archive bytes.
 * @throws When Expo cannot resolve the asset to a local file.
 */
export async function readAssetBytes(
  module: Parameters<typeof Asset.fromModule>[0],
  read: (uri: string) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const asset = Asset.fromModule(module)
  if (asset.localUri === null) await asset.downloadAsync()
  if (asset.localUri === null) throw /* plain-error: app/index.tsx shows this launch failure's message; no caller routes on a code */ new Error(`apps/mobile: asset ${asset.uri} has no local file`)
  return await read(asset.localUri)
}
