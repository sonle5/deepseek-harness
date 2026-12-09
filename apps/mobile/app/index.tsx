/**
 * The deployment screen: the bundled Web client on the phone, or the reason
 * the app cannot open it.
 *
 * The WebView runs React Native's own build of the release Web client against
 * the gateway deployment prefix. The React Native entry for that build, which
 * relays the page's requests and keeps the owner credential in native code, is
 * installed by the platform adapter; this screen owns launch state and retry.
 */
import { useEffect, useState, type ReactElement } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'

/** Expo build inputs, inlined by the Metro transformer. */
const BUILD = {
  gatewayUrl: process.env.EXPO_PUBLIC_GATEWAY_URL,
  deploymentId: process.env.EXPO_PUBLIC_DEPLOYMENT_ID,
}

/** The page before it loads, once its deployment is known, or the failure that stops it. */
type PageState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly url: string }
  | { readonly kind: 'failed'; readonly message: string }

/**
 * Resolve the page URL of this build.
 * @returns The deployment prefix the WebView loads.
 * @throws When a build input is missing.
 */
async function resolvePage(): Promise<string> {
  const { deploymentBaseUrl } = await import('../src/page-url.ts')
  return deploymentBaseUrl({ gatewayUrl: BUILD.gatewayUrl, deploymentId: BUILD.deploymentId })
}

/**
 * The deployment screen.
 * @returns The WebView, or its loading and failure states.
 */
export default function DeploymentScreen(): ReactElement {
  const [state, setState] = useState<PageState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const retry = (): void => { setAttempt(value => value + 1) }

  useEffect(() => {
    let mounted = true
    setState({ kind: 'loading' })
    void resolvePage().then(
      (url) => { if (mounted) setState({ kind: 'ready', url }) },
      (error: unknown) => {
        if (mounted) setState({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => { mounted = false }
  }, [attempt])

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      {renderState(state, attempt, retry)}
    </SafeAreaView>
  )
}

/**
 * Render one page state.
 * @param state - The screen state.
 * @param attempt - Current launch attempt, used as the WebView key.
 * @param retry - Reloads the page after a failure.
 * @returns The matching element.
 */
function renderState(state: PageState, attempt: number, retry: () => void): ReactElement {
  switch (state.kind) {
    case 'loading':
      return <ActivityIndicator style={styles.fill} testID="deployment-loading" />
    case 'failed':
      return (
        <View style={styles.failure} testID="deployment-failure">
          <Text style={styles.failureText}>{state.message}</Text>
          <Pressable onPress={retry} testID="deployment-retry"><Text style={styles.retry}>Retry</Text></Pressable>
        </View>
      )
    case 'ready':
      return (
        <WebView
          key={attempt}
          source={{ uri: state.url }}
          testID="deployment-web-client"
          originWhitelist={[state.url]}
          onContentProcessDidTerminate={retry}
        />
      )
  }
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fill: { flex: 1 },
  failure: { flex: 1, justifyContent: 'center', gap: 12, padding: 24 },
  failureText: { fontSize: 16 },
  retry: { fontSize: 16, fontWeight: '600' },
})
