import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { withApp } from "./support/app.mjs"
import { titleLine, userLine } from "./support/sandbox.mjs"
import { KEY } from "./support/terminal.mjs"

const fillEveryTab = (sandbox) => {
  for (let i = 0; i < 40; i++) {
    const cwd = join(sandbox.home, "work", `project-${i}`)
    sandbox.register(cwd)
    for (let j = 0; j < 30; j++)
      sandbox.writeSession(
        cwd,
        `s-${i}-${j}`,
        titleLine(`title ${j}`) + userLine("a long prompt ".repeat(20)),
        i * 1000 + j,
      )
    const chat = join(sandbox.home, ".claude-sessions", "chats", `chat-${i}`)
    mkdirSync(chat, { recursive: true })
    sandbox.register(chat)
    sandbox.writeSession(chat, `c-${i}`, userLine("hello"), i * 1000)
  }
}

for (const columns of [60, 80, 100])
  test(`no key clears the screen at ${columns} columns, on any tab`, () =>
    withApp(
      fillEveryTab,
      async (terminal) => {
        await terminal.waitFor((text) => text.includes("project-0"), "the list")
        await terminal.waitFor((text) => !text.includes("reading"), "titles")
        await terminal.settle()
        const walk = async (label, count = 25) => {
          const start = terminal.clears()
          for (let i = 0; i < count; i++) await terminal.press(KEY.down)
          await terminal.press(KEY.up)
          assert.equal(terminal.clears(), start, label)
          assert.match(terminal.text(), /✻ Claude/, label)
          assert.match(terminal.text(), /q quit/, label)
        }

        await terminal.press(" ")
        await walk("code")
        for (const keys of ["/", "title", "\r"]) await terminal.press(keys)
        await walk("code, filtered", 3)
        await terminal.press(KEY.esc)

        await terminal.press(KEY.right)
        await terminal.waitFor((text) => text.includes("New chat"), "the chats")
        await walk("chat")
        await terminal.press("p")
        await walk("chat, pinned", 3)

        await terminal.press(KEY.right)
        await terminal.waitFor((text) => text.includes("no scheduled"), "tab")
        await walk("scheduled", 3)
      },
      { columns, rows: 24 },
    ))
