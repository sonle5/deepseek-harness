/** Reduced-motion check shared by script-driven animations. */

/** Root attribute the theme presenter sets while the user's Reduce motion setting is `on`. */
const REDUCED_MOTION_ATTRIBUTE = 'data-dsh-reduced-motion'

/**
 * Whether script-driven motion should settle at once: the user's Reduce motion
 * setting is `on`, or it follows the OS and the OS asks for reduced motion.
 * Read it when the motion starts; environments without `matchMedia` (jsdom)
 * report only the setting.
 * @returns true when non-essential motion is reduced.
 */
export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.hasAttribute(REDUCED_MOTION_ATTRIBUTE)) return true
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}
