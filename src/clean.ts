export type CleanItem = {
  id: string
  label: string
  reason: string
  execute: () => void
}

export type CleanRow =
  | { kind: "group"; reason: string; ids: string[] }
  | { kind: "item"; item: CleanItem }

// Selection is held by id, never by position: what scrolls or moves on screen
// cannot change what gets removed.
export type CleanState = { cursor: number; selected: ReadonlySet<string> }

export const cleanRows = (items: CleanItem[]): CleanRow[] => {
  const groups = new Map<string, CleanItem[]>()
  for (const item of items)
    groups.set(item.reason, [...(groups.get(item.reason) ?? []), item])
  return [...groups].flatMap(([reason, members]): CleanRow[] => [
    { kind: "group", reason, ids: members.map((item) => item.id) },
    ...members.map((item): CleanRow => ({ kind: "item", item })),
  ])
}

export const initialCleanState = (items: CleanItem[]): CleanState => ({
  cursor: 0,
  selected: new Set(items.map((item) => item.id)),
})

export const moveClean = (
  state: CleanState,
  rows: CleanRow[],
  delta: number,
): CleanState => ({
  ...state,
  cursor: Math.max(0, Math.min(rows.length - 1, state.cursor + delta)),
})

const toggleIds = (state: CleanState, ids: string[]): CleanState => {
  const selected = new Set(state.selected)
  const remove = ids.every((id) => selected.has(id))
  for (const id of ids) {
    if (remove) selected.delete(id)
    else selected.add(id)
  }
  return { ...state, selected }
}

export const toggleCleanRow = (
  state: CleanState,
  rows: CleanRow[],
): CleanState => {
  const row = rows[state.cursor]
  if (!row) return state
  return toggleIds(state, row.kind === "group" ? row.ids : [row.item.id])
}

export const toggleAllClean = (
  state: CleanState,
  items: CleanItem[],
): CleanState =>
  toggleIds(
    state,
    items.map((item) => item.id),
  )

export const selectedCleanItems = (state: CleanState, items: CleanItem[]) =>
  items.filter((item) => state.selected.has(item.id))

// Time passes between the scan and the confirmation, and a project can come back
// to life meanwhile. Only what was chosen and still qualifies is removed.
export const runClean = async (
  chosen: CleanItem[],
  rescan: () => Promise<CleanItem[]>,
): Promise<{ failed: number }> => {
  const ids = new Set(chosen.map((item) => item.id))
  let failed = 0
  for (const item of await rescan()) {
    if (!ids.has(item.id)) continue
    try {
      item.execute()
    } catch {
      failed++
    }
  }
  return { failed }
}
