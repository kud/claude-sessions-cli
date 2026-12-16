import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  DAY,
  isReading,
  steps,
  withApp,
  writeSlowSession,
} from "./support/app.mjs"
import { line, userLine } from "./support/sandbox.mjs"
import { KEY } from "./support/terminal.mjs"

// The newest project is slow to read, so everything below happens while titles
// are still loading.
const addShelf = (sandbox) => {
  const slow = join(sandbox.home, "work", "slow")
  sandbox.register(slow)
  writeSlowSession(sandbox, slow, "slow-id", "needle slow")
  const shelf = join(sandbox.home, "work", "shelf")
  sandbox.register(shelf)
  for (const [i, name] of ["one", "two", "three"].entries())
    sandbox.writeSession(
      shelf,
      `${name}-id`,
      line({ type: "system", cwd: shelf }) + userLine(`needle ${name}`),
      (i + 1) * DAY,
    )
  return { slow, shelf }
}

const launched = async (terminal, sandbox, count = 1) => {
  await terminal.waitFor(
    () => sandbox.launches().length >= count,
    "claude to start",
  )
  return sandbox.launches()
}

const expandShelf = async (terminal) => {
  await terminal.waitFor((text) => text.includes("shelf"), "the list")
  await terminal.press(KEY.down)
  await terminal.press(" ")
  await terminal.waitFor((text) => text.includes("needle two"), "the rows")
}

test("opens the selected session in its folder while titles load", () =>
  withApp(addShelf, async (terminal, sandbox, { shelf }) => {
    await expandShelf(terminal)
    await steps(terminal, KEY.down, 2)
    assert.match(terminal.selectedRow(), /needle two/)
    assert.ok(isReading(terminal.text()), "still reading")
    terminal.send("\r")
    assert.deepEqual(await launched(terminal, sandbox), [
      { cwd: shelf, args: "--resume two-id" },
    ])
  }))

test("opens a session whose own title is still loading", () =>
  withApp(addShelf, async (terminal, sandbox, { slow }) => {
    await terminal.waitFor((text) => text.includes("shelf"), "the list")
    await terminal.press(" ")
    await terminal.press(KEY.down)
    assert.match(terminal.selectedRow(), /reading…/)
    terminal.send("\r")
    assert.deepEqual(await launched(terminal, sandbox), [
      { cwd: slow, args: "--resume slow-id" },
    ])
  }))

test("opens the row reached when moving and opening come in one burst", () =>
  withApp(addShelf, async (terminal, sandbox, { shelf }) => {
    await expandShelf(terminal)
    terminal.send(`${KEY.down}${KEY.down}${KEY.down}\r`)
    assert.deepEqual(await launched(terminal, sandbox), [
      { cwd: shelf, args: "--resume three-id" },
    ])
  }))

test("opens the same session after a match arrived above it", () =>
  withApp(
    (sandbox) => {
      const shelf = join(sandbox.home, "work", "shelf")
      sandbox.register(shelf)
      sandbox.writeSession(shelf, "one-id", userLine("needle one"), DAY)
      sandbox.writeSession(shelf, "two-id", userLine("needle two"), 2 * DAY)
      writeSlowSession(sandbox, shelf, "slow-id", "needle slow")
      return shelf
    },
    async (terminal, sandbox, shelf) => {
      await terminal.waitFor((text) => text.includes("shelf"), "the list")
      for (const keys of ["/", "needle", "\r", " "]) await terminal.press(keys)
      await steps(terminal, KEY.down, 2)
      assert.ok(isReading(terminal.text()), "still reading")
      await terminal.waitFor((text) => !isReading(text), "titles", 60_000)
      terminal.send("\r")
      assert.deepEqual(await launched(terminal, sandbox), [
        { cwd: shelf, args: "--resume two-id" },
      ])
    },
  ))

test("opens the chosen chat, not the latest one in the same folder", () =>
  withApp(
    (sandbox) => {
      const chat = join(sandbox.home, ".claude-sessions", "chats", "garden")
      sandbox.register(chat)
      sandbox.writeSession(chat, "recent-id", userLine("recent"), DAY)
      sandbox.writeSession(chat, "earlier-id", userLine("earlier"), 2 * DAY)
      return chat
    },
    async (terminal, sandbox, chat) => {
      await terminal.waitFor((text) => text.includes("search"), "the app")
      await terminal.press(KEY.right)
      await steps(terminal, KEY.down, 2)
      terminal.send("\r")
      assert.deepEqual(await launched(terminal, sandbox), [
        { cwd: chat, args: "--resume earlier-id" },
      ])
    },
  ))

test("leaving a new chat empty bins its folder, an existing one is kept", () =>
  withApp(
    (sandbox) => {
      const chat = join(sandbox.home, ".claude-sessions", "chats", "garden")
      mkdirSync(chat, { recursive: true })
      writeFileSync(join(chat, "notes.md"), "mine")
      return chat
    },
    async (terminal, sandbox, chat) => {
      await terminal.waitFor((text) => text.includes("search"), "the app")
      await terminal.press(KEY.right)
      await terminal.press(KEY.down)
      terminal.send("\r")
      assert.deepEqual(await launched(terminal, sandbox), [
        { cwd: chat, args: "" },
      ])
      await terminal.settle(600)
      assert.deepEqual(sandbox.calls("trash"), [])
      assert.ok(existsSync(join(chat, "notes.md")))

      await steps(terminal, KEY.up, 3)
      await terminal.press("\r")
      await terminal.press("Fresh")
      terminal.send("\r")
      const [, created] = await launched(terminal, sandbox, 2)
      assert.equal(created.args, "--name Fresh")
      await terminal.waitFor(() => sandbox.calls("trash").length > 0, "bin")
      assert.deepEqual(sandbox.calls("trash"), [created.cwd])
    },
  ))

test("moves the selected session while titles load, then opens it there", () =>
  withApp(
    (sandbox) => {
      const context = addShelf(sandbox)
      const destination = join(sandbox.home, "work", "target")
      mkdirSync(destination)
      return { ...context, destination }
    },
    async (terminal, sandbox, { slow, shelf, destination }) => {
      await expandShelf(terminal)
      await steps(terminal, KEY.down, 2)
      await terminal.press("M")
      assert.match(terminal.text(), /needle two/)
      assert.ok(isReading(terminal.text()), "still reading")
      await steps(terminal, KEY.down, 3)
      assert.match(terminal.selectedRow(), /target/)
      await terminal.press("\r")
      assert.match(terminal.text(), /Move needle two/)
      assert.match(terminal.text(), /to ~\/work\/target/)
      await terminal.waitFor(
        (text) => /rewrites cwd on 2 lines/.test(text),
        "the line count",
      )
      await terminal.press("y")
      await terminal.waitFor((text) => text.includes("✓ moved"), "the move")

      const source = join(sandbox.historyDir(shelf), "two-id.jsonl")
      assert.deepEqual(sandbox.calls("trash"), [source])
      const moved = readFileSync(
        join(sandbox.historyDir(destination), "two-id.jsonl"),
        "utf8",
      )
      assert.equal(
        moved,
        line({ type: "system", cwd: destination }) + userLine("needle two"),
      )
      for (const id of ["one-id", "three-id"])
        assert.ok(existsSync(join(sandbox.historyDir(shelf), `${id}.jsonl`)))
      assert.deepEqual(
        sandbox.registry().sort(),
        [slow, shelf, destination].sort(),
      )

      await terminal.press("\r")
      await terminal.press("/")
      await terminal.press("target")
      await terminal.press("\r")
      assert.match(terminal.selectedRow(), /target/)
      terminal.send("\r")
      assert.deepEqual(await launched(terminal, sandbox), [
        { cwd: destination, args: "--resume two-id" },
      ])
    },
  ))

test("a move waits until the session's title is known", () =>
  withApp(addShelf, async (terminal, sandbox) => {
    await terminal.waitFor((text) => text.includes("shelf"), "the list")
    await terminal.press(" ")
    await terminal.press(KEY.down)
    await terminal.press("M")
    await steps(terminal, KEY.down, 1)
    terminal.send("\r")
    await terminal.waitFor((text) => text.includes("Move reading…"), "confirm")
    await terminal.press("y")
    assert.match(terminal.text(), /Move /)
    assert.deepEqual(sandbox.calls("trash"), [])
    await terminal.waitFor(
      (text) => text.includes("Move needle slow"),
      "the title",
      60_000,
    )
  }))
