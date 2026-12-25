import {
  fileExtension, FileTypeIcon, fileSizeText, IconCloseFillRegular, IconWarningOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './FileCard.module.css'

/** Localized strings consumed by one pending-file card. */
export interface FileCardLabels {
  /** Card body announcement, e.g. "Pending file {name}". */
  readonly label: string
  /** Remove-button label. */
  readonly remove: string
  /** Status line while the upload is in flight. */
  readonly uploading: string
  /**
   * Failure line and retry affordance after a failed upload; a card carrying
   * a `refusal` shows that text instead and renders no retry.
   */
  readonly failed: string
  /** Retry-button label. */
  readonly retry: string
}

/** Upload display state resolved by the owner. */
export type FileCardState = 'uploading' | 'ready' | 'error'

/**
 * One pending file card: type glyph, name, size or upload status, remove, retry.
 * An error carries an optional `refusal` explaining a Host refusal; it replaces
 * the status line and withholds retry, which could only resend the refused bytes.
 */
export function FileCard({
  name, bytes, state, progress, labels, refusal, onRemove, onRetry,
}: {
  name: string
  bytes: number
  state: FileCardState
  progress?: number
  labels: FileCardLabels
  refusal?: string | undefined
  onRemove: () => void
  onRetry: () => void
}) {
  const extension = fileExtension(name).toUpperCase().slice(0, 8)
  let meta: string
  if (state === 'uploading') meta = labels.uploading
  else if (state === 'error') meta = refusal ?? labels.failed
  else meta = [extension, fileSizeText(bytes)].filter(part => part !== '').join(' ')
  const retryable = state === 'error' && refusal === undefined
  const body = (
    <span className={css.body} aria-label={retryable ? undefined : labels.label}>
      <span className={css.name}>{name}</span>
      <span className={state === 'error' ? `${css.meta} ${css.metaFailed}` : css.meta}>{meta}</span>
    </span>
  )
  return (
    <div
      className={`${css.card}${state === 'error' ? ` ${css.failed}` : ''}`}
      title={name}
    >
      <span className={css.icon} aria-hidden>
        {state === 'uploading'
          ? <span className={css.spinner} />
          : <FileTypeIcon path={name} />}
      </span>
      {retryable && (
        <button type="button" className={`${css.body} ${css.retry}`} aria-label={labels.retry} onClick={onRetry}>
          {body}
        </button>
      )}
      {!retryable && refusal === undefined && body}
      {!retryable && refusal !== undefined && (
        <Tooltip label={refusal} side="top" delayMs={300} portal openOnClick>{body}</Tooltip>
      )}
      {refusal !== undefined && <span className={css.refusedGlyph} aria-hidden><IconWarningOutlineRegular size={14} /></span>}
      <button
        type="button"
        className={retryable ? `${css.remove} ${css.removeFailed}` : css.remove}
        aria-label={labels.remove}
        onClick={onRemove}
      >
        <IconCloseFillRegular size={12} />
      </button>
      {state === 'uploading' && (
        <span className={css.progressTrack} aria-hidden>
          <span
            className={css.progressBar}
            style={progress === undefined ? undefined : { width: `${String(Math.min(1, Math.max(0, progress)) * 100)}%` }}
          />
        </span>
      )}
    </div>
  )
}
