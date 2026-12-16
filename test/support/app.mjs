import { truncateSync } from "node:fs"
import { createSandbox, titleLine } from "./sandbox.mjs"
import { openTerminal } from "./terminal.mjs"

export const DAY = 86_400
// A sparse tail: no disk used, but long enough to scan that the app is still
// reading this transcript while the test acts.
const SLOW_BYTES = 6 * 1024 ** 3

export const withApp = async (setup, run, options = {}) => {
  const sandbox = createSandbox()
  let terminal
  try {
    const context = setup(sandbox)
    terminal = openTerminal({ sandbox, ...options })
    await run(terminal, sandbox, context)
  } finally {
    await terminal?.close()
    sandbox.dispose()
  }
}

export const writeSlowSession = (sandbox, cwd, id, title) => {
  const path = sandbox.writeSession(cwd, id, titleLine(title))
  truncateSync(path, SLOW_BYTES)
  return path
}

export const isReading = (text) => text.includes("reading titles")
export const steps = async (terminal, key, count) => {
  for (let i = 0; i < count; i++) terminal.send(key)
  await terminal.settle()
}
