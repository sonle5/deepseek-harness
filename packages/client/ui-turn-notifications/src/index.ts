/** Host registration for the Desktop turn notification preference. */
import type {} from '@deepseek-ai/dsh-settings'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { TurnNotificationsConfig } from './types.ts'

export type * from './types.ts'

/** Live notification preference projected to the browser. */
export type Config = TurnNotificationsConfig

/** Live notification preference projected to the browser. */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
})

/**
 * Keep the preference out of automatic settings pages; Settings → General shows it on Desktop.
 * @param ctx - Plugin context used for optional settings presentation.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
