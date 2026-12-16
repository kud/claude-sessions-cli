import assert from "node:assert/strict"
import { test } from "node:test"
import { fitHints } from "../src/hints.ts"

const PAIRS = [
  ["↑↓", "nav"],
  ["←→", "tab"],
  ["enter", "open"],
  ["d", "delete"],
  ["r", "rename"],
  ["/", "filter"],
  ["q", "quit"],
]
const keys = (width) => fitHints(PAIRS, width).map(([key]) => key)

test("keeps every hint that fits, and drops the least useful first", () => {
  assert.deepEqual(
    keys(64),
    PAIRS.map(([key]) => key),
  )
  assert.deepEqual(keys(59), ["←→", "enter", "d", "r", "/", "q"])
  assert.deepEqual(keys(40), ["enter", "d", "/", "q"])
  assert.deepEqual(keys(10), ["enter"])
})
