/**
 * The application root: the deployment's Web client in a WebView, or the
 * reason the page cannot open.
 */
import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, SafeAreaView, StyleSheet, Text, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { readCredential } from './src/credential.ts'
import { deploymentBaseUrl } from './src/page-url.ts'
import { transportSource } from './src/web-transport.ts'

/** The page state before the client loads, or the failure that keeps it from loading. */
type PageState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly url: string; readonly injected: string }
  | { readonly kind: 'failed'; readonly message: string }

/**
 * Resolve the page for this build and launch.
 * @returns The page URL and the transport script to run before the client.
 * @throws When this device holds no credential or the build inputs are invalid.
 */
async function resolvePage(): Promise<{ url: string; injected: string }> {
  const credential = await readCredential()
  if (credential === null) throw new Error('This device has no gateway credential. Sign in on this device first.')
  const url = deploymentBaseUrl({
    gatewayUrl: process.env.EXPO_PUBLIC_GATEWAY_URL,
    deploymentId: process.env.EXPO_PUBLIC_DEPLOYMENT_ID,
  })
  return { url, injected: transportSource(url) }
}

/**
 * The application root.
 * @returns The WebView page, or its loading and failure states.
 */
export default function App(): React.JSX.Element {
  const [state, setState] = useState<PageState>({ kind: 'loading' })

  useEffect(() => {
    let mounted = true
    void resolvePage().then(
      (page) => { if (mounted) setState({ kind: 'ready', ...page }) },
      (error: unknown) => {
        if (mounted) setState({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => { mounted = false }
  }, [])

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    // The transport bridge reports page-level failures here; Phase 0 opens no socket of its own.
    console.warn('[mobile] page message', event.nativeEvent.data)
  }, [])

  let content: React.JSX.Element
  switch (state.kind) {
    case 'loading':
      content = <ActivityIndicator style={styles.fill} />
      break
    case 'failed':
      content = <Text style={styles.failure}>{state.message}</Text>
      break
    case 'ready':
      content = (
        <WebView
          source={{ uri: state.url }}
          injectedJavaScriptBeforeContentLoaded={state.injected}
          onMessage={onMessage}
          originWhitelist={[state.url]}
          allowsBackForwardNavigationGestures
          testID="deployment-web-client"
        />
      )
      break
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.fill}>{content}</View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fill: { flex: 1 },
  failure: { margin: 24, fontSize: 16 },
})
