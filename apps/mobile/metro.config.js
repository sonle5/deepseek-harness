/**
 * Metro configuration for the app.
 *
 * pnpm links workspace members through a store outside the app directory, so
 * Metro watches the workspace root and resolves modules from both the app and
 * the root. The app's React Native dependencies come from its own manifest;
 * the Web client reaches the WebView as a Vite build asset, not as a Metro
 * module.
 */
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const workspaceRoot = path.resolve(__dirname, '../..')
const config = getDefaultConfig(__dirname)

config.watchFolders = [workspaceRoot]
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
]
config.resolver.disableHierarchicalLookup = true
// The client archive is an asset the app reads at runtime, not a source module.
config.resolver.assetExts.push('gz')
config.resolver.sourceExts = config.resolver.sourceExts.filter(ext => ext !== 'gz')

module.exports = config
