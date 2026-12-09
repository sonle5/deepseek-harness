/**
 * The deployment screen.
 *
 * Phase 0 gives the shell the page inputs and the bundled client; rendering
 * the page needs the Host index injections that only the React Native adapter
 * supplies (see `src/document.ts`). Until that lands the screen reports the
 * unresolved dependency instead of showing the gateway URL, which no WebView
 * can reach with the owner credential.
 */
import { useEffect, useState, type ReactElement } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { startRuntime, type ShellRuntime } from '../src/runtime.ts'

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
    void startRuntime({ ...BUILD, readAsset: readBundledClient }).then(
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
        <View style={styles.message} testID="deployment-adapter-missing">
          <Text style={styles.body}>
            The bundled Web client is ready for deployment {state.runtime.base}, but the React Native adapter that
            injects the Host boot manifest is not part of this build yet.
          </Text>
        </View>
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

/** The bundled client asset, read once. */
async function readBundledClient(): Promise<Uint8Array> {
  const asset = require('../assets/web-bundle.tar.gz') as { localUri?: string }
  if (asset.localUri === undefined) throw new Error('apps/mobile: bundled client asset is not unpacked')
  const { File } = await import('expo-file-system')
  return new File(asset.localUri).bytes()
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fill: { flex: 1 },
  message: { flex: 1, justifyContent: 'center', gap: 12, padding: 24 },
  body: { fontSize: 16 },
  retry: { fontSize: 16, fontWeight: '600' },
})
