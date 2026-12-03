/** Attachment error and limit copy owned by the conversation input flow. */

import type { ImageAttachmentLimits } from '@deepseek-ai/dsh-attachment'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConversationKey } from './locales.ts'

/**
 * Byte count as user-facing megabytes (`10MB`, `2.5MB`).
 * @param bytes - the byte count.
 * @returns the rounded megabyte text.
 */
export function imageSizeText(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return `${Number.isInteger(mb) ? String(mb) : mb.toFixed(1)}MB`
}

/** Draft attachment kind whose upload the Host refused. */
export type AttachmentKind = 'file' | 'image'

/** Refusal codes only a file upload raises, once the user-solvable ones are mapped above. */
const FILE_ATTACHMENT_REASONS: ReadonlySet<string> = new Set([
  'INVALID_FILE_BASE64',
  'ATTACHMENT_CORRUPT',
  'ATTACHMENT_READ_FAILED',
])

/**
 * Product copy for a host attachment rejection (the `details.reason` of
 * `session/attachment-invalid` or `subagent/attachment-invalid`).
 * User-solvable reasons name the limit and the way out;
 * reasons the user cannot act on fold into one send-failed line carrying the
 * reason code for a bug report. Codes both kinds can raise (`ATTACHMENT_WRITE_FAILED`
 * also reports an image that failed normalization) and the fallback below read
 * the kind of the draft that was refused.
 * @param t - the conversation-namespace translate.
 * @param reason - the wire `details.reason` code.
 * @param limits - projected limits interpolated into count/size copy, when known.
 * @param kind - the refused draft's attachment kind.
 * @returns the banner text.
 */
export function attachmentErrorText(
  t: Translate<ConversationKey>,
  reason: string,
  limits?: ImageAttachmentLimits,
  kind: AttachmentKind = 'image',
): string {
  switch (reason) {
    case 'MODEL_DOES_NOT_SUPPORT_IMAGES': return t('image.modelUnsupported')
    // A prompt cited a file the Host has no staged upload for (expired
    // process, foreign id): solvable by re-adding the file.
    case 'FILE_NOT_STAGED': return t('file.notStaged')
    case 'ATTACHMENT_NOT_FOUND': return t('file.gone')
    case 'IMAGE_TOO_MANY_PIXELS': return t('image.tooManyPixels')
    case 'IMAGE_DIMENSION_TOO_LARGE':
      if (limits !== undefined) return t('image.dimensionTooLarge', { size: limits.maxImageDimension })
      break
    // Undecodable bytes or a declared type its bytes contradict: solvable by
    // replacing or re-exporting the file, so it reads as a format problem.
    case 'INVALID_IMAGE':
    case 'IMAGE_TYPE_MISMATCH':
      return t('image.unsupportedType')
    case 'TOO_MANY_IMAGES':
      if (limits !== undefined) return t('image.tooMany', { count: limits.maxImagesPerMessage })
      break
    case 'IMAGE_TOO_LARGE':
      if (limits !== undefined) return t('image.fileTooLarge', { size: imageSizeText(limits.maxImageBytes) })
      break
    case 'IMAGES_TOO_LARGE':
      if (limits !== undefined) return t('image.totalTooLarge', { size: imageSizeText(limits.maxMessageImageBytes) })
      break
    // A write that failed before the bytes were stored: for a file the
    // environment, not the content, refused the upload, so the copy names what
    // to check; an image can also fail normalization under this code.
    case 'ATTACHMENT_WRITE_FAILED':
      return kind === 'file' ? t('file.writeFailed') : t('image.sendFailed', { reason })
    // The deployment's attachment provider keeps no verbatim files.
    case 'ATTACHMENT_FILES_UNSUPPORTED': return t('file.storageUnsupported')
    // Subagent conversations accept no file uploads.
    case 'SUBAGENT_FILE_UNSUPPORTED': return t('file.subagentUnsupported')
    default: break
  }
  // Image drafts reject with image reasons and file drafts with file reasons,
  // so each fallback names the re-add path its own attachment kind has.
  return kind === 'file' || FILE_ATTACHMENT_REASONS.has(reason)
    ? t('file.uploadRejected', { reason })
    : t('image.sendFailed', { reason })
}
