import assert from "node:assert/strict"
import { mkdirSync, truncateSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createSandbox, titleLine, userLine } from "./support/sandbox.mjs"
import { KEY, openTerminal } from "./support/terminal.mjs"

const DAY = 86_400
// A sparse tail: no disk used, but long enough to scan that the app is still
// reading this transcript while the test acts.
const SLOW_BYTES = 6 * 1024 ** 3

const withApp = async (setup, run, options = {}) => {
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

const writeSlowSession = (sandbox, cwd, id, title) => {
  const path = sandbox.writeSession(cwd, id, titleLine(title))
  truncateSync(path, SLOW_BYTES)
  return path
}

const isReading = (text) => text.includes("reading titles")
const steps = async (terminal, key, count) => {
  for (let i = 0; i < count; i++) terminal.send(key)
  await terminal.settle()
}

const addGhosts = (sandbox, count) =>
  Array.from({ length: count }, (_, i) => {
    const cwd = join(
      sandbox.home,
      "gone",
      `ghost-${String(i).padStart(3, "0")}`,
    )
    sandbox.register(cwd, { exists: false })
    return cwd
  })

const addLiveProject = (sandbox, name = "live") => {
  const cwd = join(sandbox.home, "work", name)
  sandbox.register(cwd)
  sandbox.writeSession(cwd, "kept", userLine("keep me"), DAY)
  return cwd
}

test("the list is complete, ordered and usable while titles are read", () =>
  withApp(
    (sandbox) => {
      for (const [name, age] of [
        ["older", 2 * DAY],
        ["oldest", 3 * DAY],
      ]) {
        const cwd = join(sandbox.home, "work", name)
        sandbox.register(cwd)
        sandbox.writeSession(cwd, name, userLine(`about ${name}`), age)
      }
      const cwd = join(sandbox.home, "work", "newest")
      sandbox.register(cwd)
      writeSlowSession(sandbox, cwd, "slow", "slow title")
    },
    async (terminal) => {
      await terminal.waitFor((text) => text.includes("oldest"), "the list")
      const order = () => terminal.text().match(/newest|older|oldest/g)
      assert.deepEqual(order(), ["newest", "older", "oldest"])
      assert.match(terminal.selectedRow(), /newest/)
      terminal.send(KEY.down)
      await terminal.waitFor(() => terminal.selectedRow().includes("older"))
      assert.ok(isReading(terminal.text()), "still reading")

      await terminal.waitFor((text) => !isReading(text), "titles", 60_000)
      assert.deepEqual(order(), ["newest", "older", "oldest"])
      assert.match(terminal.selectedRow(), /older/)
      await steps(terminal, KEY.up, 1)
      await terminal.press(" ")
      assert.match(terminal.text(), /slow title/)
    },
  ))

test("a match arriving above the cursor does not redirect a deletion", () =>
  withApp(
    (sandbox) => {
      const cwd = join(sandbox.home, "work", "shelf")
      sandbox.register(cwd)
      sandbox.writeSession(cwd, "first", userLine("needle one"), DAY)
      const path = sandbox.writeSession(
        cwd,
        "second",
        userLine("needle two"),
        2 * DAY,
      )
      writeSlowSession(sandbox, cwd, "slow", "needle zero")
      return path
    },
    async (terminal, sandbox, path) => {
      await terminal.waitFor((text) => text.includes("shelf"), "the list")
      await terminal.press("/")
      await terminal.press("needle")
      await terminal.press("\r")
      await terminal.press(" ")
      await steps(terminal, KEY.down, 2)
      assert.match(terminal.selectedRow(), /needle two/)
      assert.ok(isReading(terminal.text()), "still reading")

      await terminal.waitFor((text) => !isReading(text), "titles", 60_000)
      await terminal.settle()
      assert.match(terminal.selectedRow(), /needle two/)
      await terminal.press("d")
      assert.match(terminal.text(), /Remove needle two/)
      terminal.send("y")
      await terminal.waitFor(() => sandbox.calls("trash").length > 0, "bin")
      assert.deepEqual(sandbox.calls("trash"), [path])
    },
  ))

test("a deletion waits until the session's title is known", () =>
  withApp(
    (sandbox) => {
      const cwd = join(sandbox.home, "work", "shelf")
      sandbox.register(cwd)
      return writeSlowSession(sandbox, cwd, "slow", "slow title")
    },
    async (terminal, sandbox, path) => {
      await terminal.waitFor((text) => text.includes("shelf"), "the list")
      await terminal.press(" ")
      await terminal.press(KEY.down)
      await terminal.press("d")
      assert.match(terminal.text(), /Remove reading…/)
      await terminal.press("y")
      assert.deepEqual(sandbox.calls("trash"), [])
      await terminal.waitFor(
        (text) => text.includes("Remove slow title"),
        "the title",
        60_000,
      )
      terminal.send("y")
      await terminal.waitFor(() => sandbox.calls("trash").length > 0, "bin")
      assert.deepEqual(sandbox.calls("trash"), [path])
    },
  ))

test("clean-up stays on screen and removes exactly what is selected", () =>
  withApp(
    (sandbox) => {
      const live = addLiveProject(sandbox, "ghost-live")
      writeSlowSession(sandbox, live, "slow", "slow title")
      const ghosts = addGhosts(sandbox, 110)
      return { live, ghosts }
    },
    async (terminal, sandbox, { live, ghosts }) => {
      await terminal.waitFor((text) => text.includes("ghost-live"), "the list")
      await terminal.press("/")
      await terminal.press("live")
      await terminal.press("\r")
      assert.ok(isReading(terminal.text()), "still reading")
      await terminal.press("C")
      await terminal.waitFor((text) => text.includes("ghost-000"), "the scan")
      assert.match(terminal.text(), /110 of 110 selected/)

      const clears = terminal.clears()
      await steps(terminal, KEY.down, 61)
      assert.match(terminal.text(), /Clean up/)
      assert.match(terminal.selectedRow(), /\[x\].*ghost-060/)
      await terminal.press(" ")
      assert.match(terminal.selectedRow(), /\[ \].*ghost-060/)
      // Moving on and toggling within one burst must hit the next row.
      terminal.send(`${KEY.down} `)
      await terminal.settle()
      assert.match(terminal.selectedRow(), /\[ \].*ghost-061/)
      await steps(terminal, KEY.down, 200)
      assert.match(terminal.selectedRow(), /ghost-109/)
      await steps(terminal, KEY.up, 200)
      assert.match(terminal.selectedRow(), /\[-\].*108\/110/)
      assert.equal(terminal.clears(), clears)

      await terminal.waitFor((text) => !isReading(text), "titles", 60_000)
      assert.match(terminal.text(), /108 of 110 selected/)
      await terminal.press("y")
      await terminal.waitFor((text) => !text.includes("Clean up"), "the list")
      const kept = [ghosts[60], ghosts[61]]
      await terminal.waitFor(() => sandbox.calls("trash").length === 108, "bin")
      await terminal.settle()
      assert.deepEqual(
        sandbox.calls("trash").sort(),
        ghosts
          .filter((cwd) => !kept.includes(cwd))
          .map(sandbox.historyDir)
          .sort(),
      )
      assert.deepEqual(sandbox.registry().sort(), [live, ...kept].sort())
    },
    { rows: 24, columns: 80 },
  ))

test("clean-up spares what came back, and folders still shared", () =>
  withApp(
    (sandbox) => {
      const live = join(sandbox.home, "work", "a-b")
      const twin = join(sandbox.home, "work", "a", "b")
      sandbox.register(live)
      sandbox.writeSession(live, "kept", userLine("keep me"))
      sandbox.register(twin, { exists: false })
      const [revived, gone] = addGhosts(sandbox, 2)
      return { live, revived, gone }
    },
    async (terminal, sandbox, { live, revived, gone }) => {
      await terminal.waitFor((text) => text.includes("a-b"), "the list")
      await terminal.press("C")
      assert.match(terminal.text(), /3 of 3 selected/)
      mkdirSync(revived, { recursive: true })
      sandbox.writeSession(revived, "new", userLine("back again"))
      await terminal.press("y")
      await terminal.waitFor((text) => text.includes("ghost-000"), "the list")
      assert.deepEqual(sandbox.calls("trash"), [sandbox.historyDir(gone)])
      assert.deepEqual(sandbox.registry().sort(), [live, revived].sort())
    },
  ))

test("the clean subcommand removes what is selected and exits", () =>
  withApp(
    (sandbox) => ({
      live: addLiveProject(sandbox),
      ghosts: addGhosts(sandbox, 40),
    }),
    async (terminal, sandbox, { live, ghosts }) => {
      await terminal.waitFor((text) => text.includes("40 of 40"), "the scan")
      await terminal.press("a")
      await steps(terminal, KEY.down, 40)
      await terminal.press(" ")
      assert.match(terminal.text(), /1 of 40 selected/)
      assert.equal(terminal.clears(), 0)
      terminal.send("y")
      await terminal.waitFor((text) => text.includes("[exit 0]"), "exit")
      assert.deepEqual(sandbox.calls("trash"), [sandbox.historyDir(ghosts[39])])
      assert.deepEqual(
        sandbox.registry().sort(),
        [live, ...ghosts.slice(0, 39)].sort(),
      )
    },
    { args: ["clean"], rows: 24 },
  ))

test("clean-up offers nothing when the list of projects is missing", () =>
  withApp(
    (sandbox) => {
      addLiveProject(sandbox)
      writeFileSync(join(sandbox.home, ".claude.json"), "{}")
    },
    async (terminal) => {
      await terminal.waitFor((text) => text.includes("search"), "the app")
      await terminal.settle()
      await terminal.press("C")
      assert.match(terminal.text(), /nothing to clean/)
    },
  ))

test("a row arriving above a scrolled list leaves the view where it was", () =>
  withApp(
    (sandbox) => {
      const cwd = join(sandbox.home, "work", "shelf")
      sandbox.register(cwd)
      for (let i = 0; i < 60; i++)
        sandbox.writeSession(
          cwd,
          `s${i}`,
          userLine(`needle ${String(i).padStart(2, "0")}`),
          (i + 1) * 60,
        )
      writeSlowSession(sandbox, cwd, "slow", "needle new")
    },
    async (terminal) => {
      await terminal.waitFor((text) => text.includes("shelf"), "the list")
      await terminal.press("/")
      await terminal.press("needle")
      await terminal.press("\r")
      await terminal.press(" ")
      await steps(terminal, KEY.down, 40)
      await steps(terminal, KEY.up, 5)
      const rows = () => terminal.text().match(/needle \d\d.*/g)
      const before = rows()
      assert.ok(isReading(terminal.text()), "still reading")
      assert.match(terminal.selectedRow(), /needle 34/)

      await terminal.waitFor((text) => !isReading(text), "titles", 60_000)
      await terminal.settle()
      assert.deepEqual(rows(), before)
      assert.match(terminal.selectedRow(), /needle 34/)
    },
  ))

test("quitting does not wait for the titles", () =>
  withApp(
    (sandbox) => {
      const cwd = join(sandbox.home, "work", "shelf")
      sandbox.register(cwd)
      writeSlowSession(sandbox, cwd, "slow", "slow title")
    },
    async (terminal) => {
      await terminal.waitFor((text) => text.includes("shelf"), "the list")
      assert.ok(isReading(terminal.text()), "still reading")
      terminal.send("q")
      await terminal.waitFor((text) => text.includes("[exit 0]"), "exit", 1000)
    },
  ))
