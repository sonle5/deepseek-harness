/** Command palette visibility, query, and virtual highlight. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

type State = { open: boolean; query: string; active: number }
type Actions = {
  open(draft: State): void
  close(draft: State): void
  search(draft: State, query: string): void
  highlight(draft: State, index: number): void
}

/**
 * Declare the command palette store.
 * @returns root-scoped visibility, query, and highlighted-row actions; closing clears the query.
 */
export function createPaletteStore(): EngineStoreHandle<State, Actions> {
  return defineStore({
    init: (): State => ({ open: false, query: '', active: 0 }),
    actions: {
      open: (d) => { d.open = true },
      close: (d) => { d.open = false; d.query = ''; d.active = 0 },
      search: (d, query: string) => { d.query = query; d.active = 0 },
      highlight: (d, index: number) => { d.active = index },
    },
  })
}
