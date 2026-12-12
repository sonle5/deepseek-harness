/**
 * The Expo module reference for the bundled client archive.
 *
 * `scripts/pack-bundle.ts` writes `assets/web-bundle.tar.gz` before an Expo
 * build. This module is the only place the archive is required, so loaders
 * elsewhere take the reference as a parameter and tests supply their own.
 */
import type { Asset } from 'expo-asset'

/** The `require()` result for `assets/web-bundle.tar.gz`: a module id on native, a virtual asset module on web. */
// Metro resolves the archive reference; an ESM import of a binary asset has no module to bind.
// eslint-disable-next-line typescript-eslint/no-require-imports -- Expo assets are required by module reference
export const BUNDLE_ASSET: Parameters<typeof Asset.fromModule>[0] = require('../assets/web-bundle.tar.gz') as Parameters<typeof Asset.fromModule>[0]
