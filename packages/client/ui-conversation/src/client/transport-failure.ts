/** Connection-fault detection shared by the composer and its message rendering. */

/**
 * Whether a `gateway/internal` diagnostic reports that the Carrier no longer
 * reaches the Host, rather than a Host fault. The check reads the
 * nonexported Connection client face, so a code-base build cannot hide it.
 * @param message - failure diagnostic to inspect.
 * @returns whether the diagnostic names a Connection transport failure.
 */
export function isTransportFailureMessage(message: string): boolean {
  return message.startsWith('transport failure for ')
}
