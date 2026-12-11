/**
 * The gateway credential as this device stores it.
 *
 * The credential is the owner's gateway session for this phone. It lives in
 * the platform credential store — the iOS Keychain with `AFTER_FIRST_UNLOCK`
 * plus `THIS_DEVICE_ONLY`, or the Android Keystore-backed secure store — and
 * never in the WebView, its cookies, `localStorage`, or the page HTML. The
 * shell reads it once per launch and keeps it in process memory.
 */
import * as SecureStore from 'expo-secure-store'

/** Secure-store key holding the gateway credential. */
export const CREDENTIAL_KEY = 'dsh-superagent-gateway'

/**
 * Read the stored gateway credential.
 * @returns The credential, or null when this device has none.
 */
export async function readCredential(): Promise<string | null> {
  return SecureStore.getItemAsync(CREDENTIAL_KEY, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  })
}

/**
 * Store the gateway credential for this device only.
 * @param value - The gateway session issued for this device.
 */
export async function writeCredential(value: string): Promise<void> {
  await SecureStore.setItemAsync(CREDENTIAL_KEY, value, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  })
}

/** Remove the credential from this device. */
export async function clearCredential(): Promise<void> {
  await SecureStore.deleteItemAsync(CREDENTIAL_KEY)
}
