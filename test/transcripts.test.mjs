import assert from "node:assert/strict"
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { readTranscript } from "../src/transcripts.ts"
import { line, titleLine, userLine } from "./support/sandbox.mjs"

const dir = mkdtempSync(join(tmpdir(), "transcripts-"))
after(() => rmSync(dir, { recursive: true, force: true }))

const read = (content) => {
  const path = join(dir, "session.jsonl")
  writeFileSync(path, content)
  return readTranscript(path, statSync(path).size)
}

const MEGABYTE = 1024 * 1024
const filler = (bytes) => {
  const reply = line({ type: "assistant", text: "x".repeat(1000) })
  return reply.repeat(Math.ceil(bytes / reply.length))
}

test("finds the first prompt and the last title", async () => {
  assert.deepEqual(
    await read(
      userLine("<command>ignored</command>") +
        userLine([{ type: "tool_result", tool_use_id: "1" }]) +
        userLine("# First   *prompt*") +
        userLine("second prompt") +
        titleLine("old title") +
        filler(1000) +
        titleLine("new title") +
        filler(1000),
    ),
    { prompt: "First prompt", title: "new title" },
  )
})

test("finds a title far from both ends of a large transcript", async () => {
  const content =
    filler(2 * MEGABYTE) + titleLine("buried") + filler(3 * MEGABYTE)
  assert.equal((await read(content)).title, "buried")
})

test("finds a title wherever a chunk edge cuts its line", async () => {
  const title = titleLine("on the edge é")
  const length = Buffer.byteLength(title)
  for (let offset = -2; offset <= length + 2; offset++) {
    const tail = "\n".repeat(MEGABYTE - offset)
    const { title: found } = await read(filler(5000) + title + tail)
    assert.equal(found, "on the edge é", `offset ${offset}`)
  }
})

test("ignores talk about titles, and broken or blank ones", async () => {
  const content =
    titleLine("real") +
    userLine(`look: ${titleLine("quoted")}`) +
    titleLine("   ") +
    '{"type":"custom-title","customTitle":"cut off'
  assert.equal((await read(content)).title, "real")
})

test("reads a prompt longer than a chunk and gives up after 200 lines", async () => {
  const long = `start ${"word ".repeat(60_000)}`
  assert.ok((await read(userLine(long))).prompt.startsWith("start word"))
  const reply = line({ type: "assistant" })
  assert.equal((await read(reply.repeat(199) + userLine("in"))).prompt, "in")
  assert.equal((await read(reply.repeat(200) + userLine("out"))).prompt, "")
})

test("copes with an empty transcript", async () => {
  assert.deepEqual(await read(""), { prompt: "", title: "" })
})
