import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { attachmentErrorText, imageSizeText } from '../src/client/image-labels.ts'
import { en, zh } from '../src/client/locales.ts'

const t = makeTranslate(zh, commonZh)
const enT = makeTranslate(en, commonZh)

describe('attachment rejection copy', () => {
  const limits = {
    maxImageBytes: 5 * 1024 * 1024,
    maxImagesPerMessage: 20,
    maxMessageImageBytes: 100 * 1024 * 1024,
    maxImagePixels: 40_000_000,
    maxImageDimension: 2000,
    mediaTypes: ['image/png'] as const,
  }

  it('renders megabytes without a trailing fraction unless one exists', () => {
    expect(imageSizeText(10 * 1024 * 1024)).toBe('10MB')
    expect(imageSizeText(2.5 * 1024 * 1024)).toBe('2.5MB')
  })

  it('maps user-solvable reasons to limit-naming copy', () => {
    expect(attachmentErrorText(t, 'MODEL_DOES_NOT_SUPPORT_IMAGES')).toBe('当前模型不支持图片，请切换支持图片的模型')
    expect(attachmentErrorText(t, 'IMAGE_TOO_MANY_PIXELS')).toBe('图片分辨率过大，请压缩后重试')
    expect(attachmentErrorText(t, 'INVALID_IMAGE')).toBe('仅支持 PNG、JPG、WebP、GIF 格式的图片')
    expect(attachmentErrorText(t, 'IMAGE_TYPE_MISMATCH')).toBe('仅支持 PNG、JPG、WebP、GIF 格式的图片')
    expect(attachmentErrorText(t, 'TOO_MANY_IMAGES', limits)).toBe('一条消息最多添加 20 张图片')
    expect(attachmentErrorText(t, 'IMAGE_TOO_LARGE', limits)).toBe('单张图片不能超过 5MB')
    expect(attachmentErrorText(t, 'IMAGES_TOO_LARGE', limits)).toBe('图片总大小超过 100MB，请移除部分图片')
    expect(attachmentErrorText(t, 'IMAGE_DIMENSION_TOO_LARGE', limits)).toBe('图片宽高不能超过 2000px，请缩小后重试')
    expect(attachmentErrorText(enT, 'TOO_MANY_IMAGES', limits)).toBe('A message can include up to 20 images')
  })

  it('gives each file refusal the cause and the way out it names', () => {
    expect(attachmentErrorText(t, 'FILE_NOT_STAGED', undefined, 'file')).toBe('文件尚未上传成功，请重新添加后再试')
    expect(attachmentErrorText(t, 'ATTACHMENT_NOT_FOUND', undefined, 'file')).toBe('文件已不存在，请重新添加')
    expect(attachmentErrorText(t, 'ATTACHMENT_WRITE_FAILED', undefined, 'file')).toBe('未能保存文件，请检查磁盘剩余空间和写入权限')
    expect(attachmentErrorText(t, 'ATTACHMENT_FILES_UNSUPPORTED', undefined, 'file')).toBe('当前环境不支持上传文件')
    expect(attachmentErrorText(t, 'SUBAGENT_FILE_UNSUPPORTED', undefined, 'file')).toBe('子代理对话不支持上传文件')
    expect(attachmentErrorText(enT, 'ATTACHMENT_WRITE_FAILED', undefined, 'file')).toBe("Couldn't save the file; check free disk space and permissions")
  })

  it('keeps the image copy for write and read failures an image can raise', () => {
    expect(attachmentErrorText(t, 'ATTACHMENT_WRITE_FAILED', undefined, 'image')).toBe('图片发送失败（ATTACHMENT_WRITE_FAILED），请重新添加图片后再试')
    expect(attachmentErrorText(t, 'ATTACHMENT_CORRUPT', undefined, 'image')).toBe('图片发送失败（ATTACHMENT_CORRUPT），请重新添加图片后再试')
    expect(attachmentErrorText(enT, 'ATTACHMENT_READ_FAILED', undefined, 'image')).toBe('Sending images failed (ATTACHMENT_READ_FAILED); re-add them and try again')
  })

  it('folds unknown reasons into the line of the attachment kind that raised them', () => {
    expect(attachmentErrorText(t, 'ATTACHMENT_CORRUPT', undefined, 'file')).toBe('文件上传失败（ATTACHMENT_CORRUPT），请重新添加文件后再试')
    expect(attachmentErrorText(enT, 'ATTACHMENT_READ_FAILED', undefined, 'file')).toBe('File upload failed (ATTACHMENT_READ_FAILED); re-add the file and try again')
    expect(attachmentErrorText(t, 'SOMETHING_NEW')).toBe('图片发送失败（SOMETHING_NEW），请重新添加图片后再试')
  })

  it('folds unknown reasons and limit reasons without projected limits into the send-failed line', () => {
    expect(attachmentErrorText(t, 'INVALID_IMAGE_BASE64')).toBe('图片发送失败（INVALID_IMAGE_BASE64），请重新添加图片后再试')
    expect(attachmentErrorText(t, 'TOO_MANY_IMAGES')).toBe('图片发送失败（TOO_MANY_IMAGES），请重新添加图片后再试')
    expect(attachmentErrorText(t, 'IMAGE_TOO_LARGE')).toBe('图片发送失败（IMAGE_TOO_LARGE），请重新添加图片后再试')
    expect(attachmentErrorText(t, 'IMAGES_TOO_LARGE')).toBe('图片发送失败（IMAGES_TOO_LARGE），请重新添加图片后再试')
    expect(attachmentErrorText(t, 'IMAGE_DIMENSION_TOO_LARGE')).toBe('图片发送失败（IMAGE_DIMENSION_TOO_LARGE），请重新添加图片后再试')
  })
})
