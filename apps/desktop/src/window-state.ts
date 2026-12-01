/** Main window placement remembered across launches in Electron userData. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Rectangle, Size } from 'electron'
import { z } from 'zod'

const rectangleSchema = z.object({ x: z.int(), y: z.int(), width: z.int().positive(), height: z.int().positive() })
const windowStateSchema = z.object({ bounds: rectangleSchema, maximized: z.boolean(), fullScreen: z.boolean() })

/** Restored (normal) bounds in screen coordinates, with the maximized and full-screen flags applied on top of them. */
export type DesktopWindowState = z.infer<typeof windowStateSchema>

function windowStatePath(userData: string): string {
  return join(userData, 'desktop', 'window-state.json')
}

/**
 * Read the placement saved when the main window last closed.
 * @param userData - Electron userData directory.
 * @returns Saved placement, or undefined when missing, invalid or unreadable.
 */
export function readDesktopWindowState(userData: string): DesktopWindowState | undefined {
  try {
    return windowStateSchema.parse(JSON.parse(readFileSync(windowStatePath(userData), 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('desktop window state: using the default window size because the saved state could not be read', error)
    }
    return undefined
  }
}

/**
 * Remember the main window placement; write failure only loses the placement for the next launch.
 * @param userData - Electron userData directory.
 * @param state - Placement of the main window.
 */
export function writeDesktopWindowState(userData: string, state: DesktopWindowState): void {
  try {
    const directory = join(userData, 'desktop')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(windowStatePath(userData), `${JSON.stringify(state)}\n`, { mode: 0o600 })
  } catch (error) {
    console.warn('desktop window state: window placement could not be saved for the next launch', error)
  }
}

function overlap(a: Rectangle, b: Rectangle): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high))
}

/**
 * Fit saved bounds to the connected displays. Bounds stay on the display whose work area they overlap most,
 * moved and shrunk only as far as needed to lie inside it; bounds that overlap no display are centered on the
 * primary display. The size never drops below `minimum`, even on a smaller work area.
 * @param saved - Bounds saved at the previous close.
 * @param workAreas - Work areas of the connected displays.
 * @param primary - Work area of the primary display.
 * @param minimum - Minimum window size.
 * @returns Bounds for the new window.
 */
export function placeDesktopWindow(saved: Rectangle, workAreas: readonly Rectangle[], primary: Rectangle, minimum: Size): Rectangle {
  let target: Rectangle | undefined
  let largest = 0
  for (const area of workAreas) {
    const size = overlap(saved, area)
    if (size > largest) { largest = size; target = area }
  }
  const area = target ?? primary
  const width = Math.max(minimum.width, Math.min(saved.width, area.width))
  const height = Math.max(minimum.height, Math.min(saved.height, area.height))
  if (target === undefined) {
    return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height }
  }
  return {
    x: clamp(saved.x, area.x, area.x + area.width - width),
    y: clamp(saved.y, area.y, area.y + area.height - height),
    width, height,
  }
}
