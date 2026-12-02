import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { placeDesktopWindow, readDesktopWindowState, writeDesktopWindowState } from '../src/window-state.ts'

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-window-state-'))
  onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
  return directory
}

function silenceWarnings() {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warn.mockRestore() })
  return warn
}

describe('saved window state', () => {
  it('reads back the placement written at the previous close', () => {
    const directory = fixture()
    expect(readDesktopWindowState(directory)).toBeUndefined()
    const state = { bounds: { x: -1200, y: 80, width: 1100, height: 760 }, maximized: true, fullScreen: false }
    writeDesktopWindowState(directory, state)
    expect(readDesktopWindowState(directory)).toEqual(state)
    expect(JSON.parse(readFileSync(join(directory, 'desktop', 'window-state.json'), 'utf8'))).toEqual(state)
  })

  it.each(['', '{broken', '{"bounds":{"x":0,"y":0,"width":0,"height":600},"maximized":false,"fullScreen":false}',
    '{"bounds":{"x":0.5,"y":0,"width":800,"height":600},"maximized":false,"fullScreen":false}',
    '{"bounds":{"x":0,"y":0,"width":800,"height":600},"maximized":"no","fullScreen":false}'])('ignores an invalid saved state: %s', (value) => {
    const directory = fixture()
    writeDesktopWindowState(directory, { bounds: { x: 0, y: 0, width: 800, height: 600 }, maximized: false, fullScreen: false })
    writeFileSync(join(directory, 'desktop', 'window-state.json'), value)
    const warn = silenceWarnings()
    expect(readDesktopWindowState(directory)).toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })

  it('keeps a write failure from blocking closing', () => {
    const directory = fixture()
    writeFileSync(join(directory, 'desktop'), 'not a directory')
    const warn = silenceWarnings()
    const state = { bounds: { x: 0, y: 0, width: 800, height: 600 }, maximized: false, fullScreen: false }
    expect(() => { writeDesktopWindowState(directory, state) }).not.toThrow()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('opens at the default size when the saved state cannot be read', () => {
    const directory = fixture()
    mkdirSync(join(directory, 'desktop', 'window-state.json'), { recursive: true })
    const warn = silenceWarnings()
    expect(readDesktopWindowState(directory)).toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
  })
})

describe('window placement', () => {
  const primary = { x: 0, y: 25, width: 1440, height: 875 }
  const external = { x: 1440, y: 0, width: 2560, height: 1415 }
  const minimum = { width: 520, height: 600 }

  it('keeps bounds that lie inside a connected display', () => {
    expect(placeDesktopWindow({ x: 200, y: 80, width: 1100, height: 760 }, [primary, external], primary, minimum))
      .toEqual({ x: 200, y: 80, width: 1100, height: 760 })
    expect(placeDesktopWindow({ x: 2000, y: 100, width: 1600, height: 1000 }, [primary, external], primary, minimum))
      .toEqual({ x: 2000, y: 100, width: 1600, height: 1000 })
  })

  it('stays on the display holding most of the window and moves it fully inside', () => {
    expect(placeDesktopWindow({ x: 1200, y: -40, width: 1100, height: 760 }, [primary, external], primary, minimum))
      .toEqual({ x: 1440, y: 0, width: 1100, height: 760 })
  })

  it('centers bounds from a disconnected display on the primary display and shrinks them to fit', () => {
    expect(placeDesktopWindow({ x: 2000, y: 100, width: 1600, height: 1000 }, [primary], primary, minimum))
      .toEqual({ x: 0, y: 25, width: 1440, height: 875 })
    expect(placeDesktopWindow({ x: 2000, y: 100, width: 1100, height: 760 }, [primary], primary, minimum))
      .toEqual({ x: 170, y: 83, width: 1100, height: 760 })
  })

  it('never restores a size below the minimum window size', () => {
    const small = { x: 0, y: 0, width: 480, height: 500 }
    expect(placeDesktopWindow({ x: 0, y: 0, width: 400, height: 400 }, [small], small, minimum))
      .toEqual({ x: 0, y: 0, width: 520, height: 600 })
  })
})
