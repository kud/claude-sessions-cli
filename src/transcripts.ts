import { open } from "fs/promises"
import type { FileHandle } from "fs/promises"

export type TranscriptMeta = { title: string; prompt: string }
export type TranscriptFile = { path: string; mtime: number; size: number }

const HEAD_CHUNK = 64 * 1024
const SCAN_CHUNK = 1024 * 1024
// Scan chunks overlap by this much, so a title line cut by a chunk edge is whole
// in the next one. Title lines are a few hundred bytes.
const SCAN_OVERLAP = 64 * 1024
const MAX_PROMPT_LINES = 200
const MAX_PROMPT_LINE_BYTES = 32 * 1024 * 1024
const CONCURRENT_READS = 6
const NEWLINE = 0x0a
const SPACE = 0x20
// Quotes included: inside another JSON string they are escaped, so a transcript
// that merely talks about titles does not match.
const TITLE_MARKER = Buffer.from('"custom-title"')
const USER_MARKER = Buffer.from('"user"')

export const normaliseSessionText = (value: string) =>
  value
    .trim()
    .replace(/^#+\s+/, "")
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s*)?/, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 200)

const parseLine = (line: Buffer) => {
  try {
    return JSON.parse(line.toString("utf8"))
  } catch {
    return undefined
  }
}

const promptOf = (line: Buffer): string | undefined => {
  if (!line.includes(USER_MARKER)) return undefined
  const entry = parseLine(line)
  const content = entry?.message?.content
  if (
    entry?.type !== "user" ||
    typeof content !== "string" ||
    content.startsWith("<") ||
    content.includes("tool_use_id")
  )
    return undefined
  return normaliseSessionText(content)
}

const titleOf = (line: Buffer): string => {
  const entry = parseLine(line)
  if (entry?.type !== "custom-title") return ""
  const value =
    entry.customTitle ?? entry.sessionTitle ?? entry.title ?? entry.name
  return typeof value === "string" ? normaliseSessionText(value) : ""
}

const readAt = async (file: FileHandle, start: number, length: number) => {
  const { buffer, bytesRead } = await file.read(
    Buffer.allocUnsafe(length),
    0,
    length,
    start,
  )
  return buffer.subarray(0, bytesRead)
}

const readPrompt = async (file: FileHandle): Promise<string> => {
  let pending: Buffer = Buffer.alloc(0)
  let position = 0
  let seen = 0
  let chunkSize = HEAD_CHUNK
  while (true) {
    const chunk = await readAt(file, position, chunkSize)
    const atEnd = chunk.length === 0
    position += chunk.length
    // Doubling keeps a single very long line from being copied over and over.
    chunkSize *= 2
    pending = Buffer.concat([pending, chunk])
    let from = 0
    while (from < pending.length) {
      const newline = pending.indexOf(NEWLINE, from)
      if (newline === -1 && !atEnd) break
      const end = newline === -1 ? pending.length : newline
      const line = pending.subarray(from, end)
      from = end + 1
      if (!line.some((byte) => byte > SPACE)) continue
      if (++seen > MAX_PROMPT_LINES) return ""
      const prompt = promptOf(line)
      if (prompt !== undefined) return prompt
    }
    if (atEnd) return ""
    pending = pending.subarray(from)
    if (pending.length > MAX_PROMPT_LINE_BYTES) return ""
  }
}

// The last title wins and can sit anywhere, so read backwards and stop at the
// first one found.
const readTitle = async (file: FileHandle, size: number): Promise<string> => {
  for (let end = size; end > 0; end -= SCAN_CHUNK) {
    const start = Math.max(0, end - SCAN_CHUNK)
    const length = Math.min(size, end + SCAN_OVERLAP) - start
    const chunk = await readAt(file, start, length)
    const reachesEnd = start + length >= size
    let match = chunk.lastIndexOf(TITLE_MARKER)
    while (match !== -1) {
      const before = chunk.lastIndexOf(NEWLINE, match)
      if (before === -1 && start > 0) break
      const after = chunk.indexOf(NEWLINE, match)
      if (after !== -1 || reachesEnd) {
        const title = titleOf(
          chunk.subarray(before + 1, after === -1 ? chunk.length : after),
        )
        if (title) return title
      }
      if (before <= 0) break
      match = chunk.lastIndexOf(TITLE_MARKER, before - 1)
    }
  }
  return ""
}

export const readTranscript = async (
  path: string,
  size: number,
): Promise<TranscriptMeta> => {
  const file = await open(path, "r")
  try {
    return {
      prompt: await readPrompt(file),
      title: await readTitle(file, size),
    }
  } finally {
    await file.close()
  }
}

export const readPromptFrom = async (path: string): Promise<string> => {
  const file = await open(path, "r")
  try {
    return await readPrompt(file)
  } finally {
    await file.close()
  }
}

const known = new Map<
  string,
  { mtime: number; size: number; meta: TranscriptMeta }
>()
const reading = new Map<string, Promise<TranscriptMeta>>()
const queue: (() => Promise<void>)[] = []
let active = 0

const pump = () => {
  while (active < CONCURRENT_READS && queue.length) {
    active++
    void queue.shift()!().finally(() => {
      active--
      pump()
    })
  }
}

export const knownMeta = ({
  path,
  mtime,
  size,
}: TranscriptFile): TranscriptMeta | undefined => {
  const entry = known.get(path)
  return entry?.mtime === mtime && entry.size === size ? entry.meta : undefined
}

// Never rejects: an unreadable transcript simply has no title and no prompt.
export const requestMeta = (file: TranscriptFile): Promise<TranscriptMeta> => {
  const ready = knownMeta(file)
  if (ready) return Promise.resolve(ready)
  const key = `${file.path}\0${file.mtime}\0${file.size}`
  const running = reading.get(key)
  if (running) return running
  const request = new Promise<TranscriptMeta>((resolve) => {
    queue.push(async () => {
      try {
        const meta = await readTranscript(file.path, file.size)
        known.set(file.path, { mtime: file.mtime, size: file.size, meta })
        resolve(meta)
      } catch {
        resolve({ title: "", prompt: "" })
      }
      reading.delete(key)
    })
  })
  reading.set(key, request)
  pump()
  return request
}
