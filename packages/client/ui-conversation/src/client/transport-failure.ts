/** Carrier-fault detection for Localized prompt failures. */

/**
 * Whether a failure message carries the Connection carrier's transport wording,
 * as `carrierFailure` folds it (`client api: <method> failed: transport failure
 * for …`), so a surfaced refusal can name the outage instead of the diagnostic.
 * @param message - failure diagnostic to inspect.
 * @returns whether the diagnostic reports a transport failure.
 */
export function namesTransportFailure(message: string): boolean {
  return message.includes('transport failure for ')
}
