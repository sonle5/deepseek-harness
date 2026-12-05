/**
 * App-wide outage strip: the sidebar launcher row hides the
 * {@link ConnectionIndicator} in the collapsed rail, so the frame's overlay
 * layer carries the same control for every sidebar width without occupying a
 * single-occupant seat.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { ConnectionIndicator } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConnectionIndicatorState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import type { SettingsRootInjected } from './shell-contract.ts'
import css from './ConnectionStrip.module.css'

/** How long the recovered confirmation stays after reconnection; matches the launcher pill. */
const RECOVERY_CONFIRMATION_MS = 2_000

/** Props of the frame's outage strip: the connection lifecycle and the launcher's recovery action. */
type ConnectionStripProps = InjectFace<
  Pick<SettingsRootInjected, 'reconnect'> & { readonly hooks: Pick<SettingsRootInjected['hooks'], 'connectionState'> }
> & PropsLocale<'settings'>

/**
 * Render the outage and recovery control over the bottom edge of the frame.
 * @param props - Connection lifecycle hook and the launcher's reconnect action.
 * @returns the strip while the connection is recovering, or null without an outage.
 */
export function ConnectionStrip({ useConnectionState, reconnect, t }: ConnectionStripProps) {
  const connectionState = useConnectionState(state => state)
  const previousState = useRef(connectionState)
  const [recoveredState, setRecoveredState] = useState<ConnectionState | undefined>()
  // Layout timing: the exit fade starts in the commit that withdraws the confirmation.
  useLayoutEffect(() => {
    const previous = previousState.current
    previousState.current = connectionState
    if (connectionState !== 'connected') return
    if (previous !== 'disconnected' && previous !== 'connecting') return
    setRecoveredState('connected')
    const timeout = window.setTimeout(() => { setRecoveredState(undefined) }, RECOVERY_CONFIRMATION_MS)
    return () => { window.clearTimeout(timeout) }
  }, [connectionState])

  let state: ConnectionIndicatorState | undefined
  if (connectionState === 'connecting') state = 'connecting'
  else if (connectionState === 'disconnected') state = 'disconnected'
  else if (recoveredState === 'connected') state = 'recovered'

  return (
    <div className={css.strip} data-connection-strip>
      <ConnectionIndicator
        state={state}
        disconnectedLabel={t('connection.error')}
        connectingLabel={t('connection.connecting')}
        recoveredLabel={t('connection.connected')}
        reconnectActionLabel={t('connection.reconnect')}
        restartActionLabel={t('connection.restart')}
        onReconnect={reconnect}
      />
    </div>
  )
}
