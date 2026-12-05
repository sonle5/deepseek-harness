import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import css from './Brand.module.css'

/** Locale namespace carrying the product name. */
export const NS = 'brandNexus'

type NexusBrandMarkProps = SidebarBrandMarkOwnerProps & PropsLocale<typeof NS> & {
  readonly className?: string | undefined
}

/** The N monogram Nexus Composer has shipped since its first release. */
export const NEXUS_MONOGRAM = 'M24 20H37L61 48V20H72V76H59L35 48V76H24Z'

/**
 * Render the product monogram in the OneNexus tile: Composer's N, carried over
 * now that the two products are one application, centred in a hairline square
 * with the 16:28 glyph-to-tile ratio of the onenexus.cloud wordmark. The glyph
 * is a single filled path, so it takes its colour from `currentColor` and needs
 * no per-theme artwork.
 * @param props - Host-supplied mark presentation and the brand copy; `size` is the tile's outer edge.
 * @returns the tiled Nexus monogram.
 */
export function NexusBrandMark({ size, className, t }: NexusBrandMarkProps) {
  const glyph = Math.round((size * 16) / 28)
  return (
    <span
      className={[css.mark, className].filter(Boolean).join(' ')}
      style={{ width: size, height: size }}
      data-nexus-brand-tile=""
    >
      <svg
        className={css.glyph}
        width={glyph}
        height={glyph}
        viewBox="0 0 96 96"
        data-nexus-brand-mark=""
        role="img"
        aria-label={t('product.name')}
      >
        <path d={NEXUS_MONOGRAM} fill="currentColor" />
      </svg>
    </span>
  )
}

/**
 * Render the Nexus wordmark without its independently slotted mark.
 * @param props - the brand copy.
 * @returns the Nexus wordmark.
 */
export function NexusBrandName({ t }: PropsLocale<typeof NS>) {
  return (
    <span className={css.wordmark}>
      <span>{t('product.name')}</span>
    </span>
  )
}
