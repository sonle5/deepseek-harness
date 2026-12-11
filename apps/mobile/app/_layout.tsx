/** Router root: a stack with the page and the server diagnostic. */
import { Stack } from 'expo-router'
import type { ReactElement } from 'react'

/**
 * The application's navigation stack.
 * @returns The stack with headers hidden; each screen owns its own layout.
 */
export default function RootLayout(): ReactElement {
  return <Stack screenOptions={{ headerShown: false }} />
}
