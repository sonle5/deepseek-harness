import { describe, expect, it } from 'vitest'
import { normalizeAria } from './scaffold.ts'

const cwd = '/workspace/project'

describe('normalizeAria', () => {
  it('collapses a review comment\'s age whether it ends a label or stands mid-text', () => {
    expect(normalizeAria('- region "R2–4 · 在 aaaaaaa 上 lin 1 个月前"', cwd, true))
      .toBe('- region "R2–4 · 在 aaaaaaa 上 lin {{age}}前"')
    expect(normalizeAria('- text: octo 2 小时前 作者', cwd, true)).toBe('- text: octo {{age}}前 作者')
  })

  it('collapses the zero-age wording that carries no count', () => {
    expect(normalizeAria('- text: 刚刚', cwd, true)).toBe('- text: {{age}}')
    expect(normalizeAria('- text: now', cwd, true)).toBe('- text: {{age}}')
  })

  it('leaves a word that merely contains a unit', () => {
    expect(normalizeAria('- text: unknown nowhere', cwd, true)).toBe('- text: unknown nowhere')
    expect(normalizeAria('- text: 1 month 2 minutes', cwd, true)).toBe('- text: 1 month 2 minutes')
  })

  it('keeps a spent time that is not an age', () => {
    expect(normalizeAria('- text: 2 小时 13 分 4 秒', cwd, true)).toBe('- text: 2 小时 13 分 4 秒')
  })

  it('leaves the age verbatim when the capture does not ask for it', () => {
    expect(normalizeAria('- text: 在 aaaaaaa 上 lin 1 个月前', cwd, false)).toBe('- text: 在 aaaaaaa 上 lin 1 个月前')
  })
})
