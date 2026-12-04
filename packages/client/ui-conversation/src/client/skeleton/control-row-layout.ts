/** Content-sized text collapse for the composer's two control groups. */

/**
 * Collapse control text only when the expanded controls cannot share a line:
 * the model text goes first, then the permission text if the row still cannot
 * fit. The model and permission seats consume the row's inherited display
 * variables; wrapping remains available when even the icons cannot fit.
 * Content, visibility and font changes measure each state synchronously and
 * record the width each collapse saves. A size notification re-applies those
 * recorded savings against the current layout in the same delivery, so the
 * collapse decision never lags the row it describes; the loop guard lives on
 * the mutation and font paths instead, which do toggle the observed row.
 * @param row - Composer control row with its leading and trailing groups.
 * @returns Disconnect the layout observers and font listener.
 */
export function observeControlRow(row: HTMLElement): () => void {
  let modelSaving = 0
  let permissionSaving = 0
  const demand = (): { needed: number; available: number } => {
    const style = getComputedStyle(row)
    const available = row.getBoundingClientRect().width
      - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const widths = Array.from(row.children, child => child.getBoundingClientRect().width)
      .filter(width => width > 0)
    const needed = widths.reduce((sum, width) => sum + width, 0)
      + Math.max(0, widths.length - 1) * parseFloat(style.columnGap)
    return { needed, available }
  }
  const apply = (expanded: number, available: number): void => {
    const model = expanded > available
    row.toggleAttribute('data-model-compact', model)
    row.toggleAttribute('data-permission-compact', model && expanded - modelSaving > available)
  }
  const measure = (): void => {
    // Always measure expanded demand, including text changed while collapsed.
    row.removeAttribute('data-model-compact')
    row.removeAttribute('data-permission-compact')
    const { needed: expanded, available } = demand()
    row.setAttribute('data-model-compact', '')
    const withoutModel = demand().needed
    row.setAttribute('data-permission-compact', '')
    modelSaving = expanded - withoutModel
    permissionSaving = withoutModel - demand().needed
    apply(expanded, available)
  }
  const resized = (): void => {
    const { needed, available } = demand()
    const expanded = needed
      + (row.hasAttribute('data-model-compact') ? modelSaving : 0)
      + (row.hasAttribute('data-permission-compact') ? permissionSaving : 0)
    apply(expanded, available)
  }
  // A size notification only re-applies the recorded savings: `resized` reads the
  // layout as it is and adds back what each active collapse saves, so it never
  // forces a layout of the row it toggles. Deferring that decision by a frame lets
  // the row paint mid-transition — the permission text wraps, the composer seat
  // grows for one frame, and every descendant of the scroll body is restyled. The
  // loop guard belongs on `measure`, which does toggle the observed row; it only
  // runs for mutations and font loads, never from a size notification.
  const resize = new ResizeObserver(resized)
  resize.observe(row)
  for (const child of row.children) resize.observe(child)
  const mutation = new MutationObserver(measure)
  mutation.observe(row, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['hidden'],
  })
  const fonts = document.fonts
  fonts.addEventListener('loadingdone', measure)
  measure()
  return () => {
    resize.disconnect()
    mutation.disconnect()
    fonts.removeEventListener('loadingdone', measure)
  }
}
