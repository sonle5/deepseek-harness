/**
 * The deployment screen.
 *
 * The screen prepares the launch — credential, bundled client, the deployment's
 * page — and shows it at the page URL.
 */
import { useEffect, useState, type ReactElement } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import { readAssetBytes } from '../src/asset.ts'
import { BUNDLE_ASSET } from '../src/bundle-asset.ts'
import { loadPageHtml } from '../src/page.ts'
import { startRuntime, type ShellRuntime } from '../src/runtime.ts'
import { relayHeaders } from '../src/shell.ts'

/** Expo build inputs, inlined by the Metro transformer. */
const BUILD = {
  gatewayUrl: process.env.EXPO_PUBLIC_GATEWAY_URL,
  deploymentId: process.env.EXPO_PUBLIC_DEPLOYMENT_ID,
}

/** What the shell has resolved for this launch. */
type LaunchState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly runtime: ShellRuntime }
  | { readonly kind: 'failed'; readonly message: string }

/**
 * The deployment screen.
 * @returns The launch state of the shell.
 */
export default function DeploymentScreen(): ReactElement {
  const [state, setState] = useState<LaunchState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let mounted = true
    setState({ kind: 'loading' })
    void startRuntime({
      ...BUILD,
      readAsset: readBundledClient,
      loadPage: async (url, credential) => await loadPageHtml(
        fetch,
        url,
        // The page navigation and the page's own requests name one deployment.
        Object.fromEntries(Object.entries(relayHeaders({ base: url, files: new Map() }, credential, {})).map(
          ([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value],
        )),
      ),
    }).then(
      (runtime) => { if (mounted) setState({ kind: 'ready', runtime }) },
      (error: unknown) => {
        if (mounted) setState({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => { mounted = false }
  }, [attempt])

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      {renderState(state, () => { setAttempt(value => value + 1) })}
    </SafeAreaView>
  )
}

/**
 * Render one launch state.
 * @param state - The state to show.
 * @param retry - Reloads the launch.
 * @returns The matching element.
 */
function renderState(state: LaunchState, retry: () => void): ReactElement {
  switch (state.kind) {
    case 'loading':
      return <ActivityIndicator style={styles.fill} testID="deployment-loading" />
    case 'ready':
      return (
        <WebView
          testID="deployment-web-client"
          source={{ html: state.runtime.document, baseUrl: state.runtime.url }}
          originWhitelist={[`${new URL(state.runtime.url).origin}/*`]}
          onContentProcessDidTerminate={retry}
        />
      )
    case 'failed':
      return (
        <View style={styles.message} testID="deployment-failure">
          <Text style={styles.body}>{state.message}</Text>
          <Pressable onPress={retry} testID="deployment-retry"><Text style={styles.retry}>Retry</Text></Pressable>
        </View>
      )
  }
}

/** The bundled client archive, read once per launch. */
async function readBundledClient(): Promise<Uint8Array> {
  const { File } = await import('expo-file-system')
  return await readAssetBytes(BUNDLE_ASSET, async uri => new File(uri).bytes())
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fill: { flex: 1 },
  message: { flex: 1, justifyContent: 'center', gap: 12, padding: 24 },
  body: { fontSize: 16 },
  retry: { fontSize: 16, fontWeight: '600' },
})
