import { spawn } from "node:child_process"
import { StringDecoder } from "node:string_decoder"
import { fileURLToPath } from "node:url"

const DEFAULT_BIN = fileURLToPath(
  new URL("../../dist/index.js", import.meta.url),
)

export const KEY = {
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  esc: "\x1b",
}

// Just enough of a terminal to know what is on screen: cursor moves, erases and
// scrolling. Colours and modes are dropped, every character is one cell.
const createScreen = (rows) => {
  let lines = Array.from({ length: rows }, () => [])
  let y = 0
  let x = 0
  let rest = ""
  let clears = 0
  let scrollbackClears = 0

  const csi = (params, final) => {
    const [first = 0, second = 0] = params.split(";").map((n) => Number(n) || 0)
    if (final === "A") y = Math.max(0, y - (first || 1))
    else if (final === "B") y = Math.min(rows - 1, y + (first || 1))
    else if (final === "C") x += first || 1
    else if (final === "D") x = Math.max(0, x - (first || 1))
    else if (final === "E") [y, x] = [Math.min(rows - 1, y + (first || 1)), 0]
    else if (final === "G") x = Math.max(0, first - 1)
    else if (final === "H")
      [y, x] = [Math.max(0, first - 1), Math.max(0, second - 1)]
    else if (final === "K")
      lines[y] =
        first === 2 ? [] : first === 1 ? lines[y] : lines[y].slice(0, x)
    else if (final === "J") {
      if (first === 3) scrollbackClears++
      else if (first === 2) {
        clears++
        lines = lines.map(() => [])
      } else {
        if (y === 0 && x === 0) clears++
        lines = lines.map((row, i) =>
          i < y ? row : i === y ? row.slice(0, x) : [],
        )
      }
    }
  }

  return {
    write: (chunk) => {
      const input = rest + chunk
      rest = ""
      for (let i = 0; i < input.length;) {
        const char = input[i]
        if (char === "\x1b") {
          const tail = input.slice(i)
          const match =
            /^\x1b\[([\d;?<>=]*)([@-~])/.exec(tail) ??
            /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(tail) ??
            /^\x1b[^[\]]/.exec(tail)
          if (!match) {
            rest = tail
            return
          }
          if (match[2]) csi(match[1], match[2])
          i += match[0].length
          continue
        }
        if (char === "\n") {
          if (y === rows - 1) lines = [...lines.slice(1), []]
          else y++
        } else if (char === "\r") x = 0
        else {
          while (lines[y].length < x) lines[y].push(" ")
          lines[y][x++] = char
        }
        i++
      }
    },
    lines: () => lines.map((row) => row.join("").trimEnd()),
    clears: () => clears,
    scrollbackClears: () => scrollbackClears,
  }
}

export const openTerminal = ({
  sandbox,
  args = ["--no-banner"],
  rows = 30,
  columns = 100,
  bin = DEFAULT_BIN,
}) => {
  const quoted = [process.execPath, bin, ...args]
    .map((part) => `'${part}'`)
    .join(" ")
  const command = `stty rows ${rows} cols ${columns}; ${quoted}; printf '\\n[exit %s]' $?`
  // script(1) gives the app a real pseudo-terminal. The macOS one refuses Node's
  // socket-backed stdin, hence the pipe through cat.
  const wrapper =
    process.platform === "darwin"
      ? 'cat | /usr/bin/script -q /dev/null /bin/sh -c "$0"'
      : 'cat | /usr/bin/script -qfec "$0" /dev/null'
  const child = spawn("/bin/sh", ["-c", wrapper, command], {
    env: { ...sandbox.env, SHELL: "/bin/sh" },
    cwd: sandbox.home,
    detached: true,
  })
  child.stdin.on("error", () => {})
  const startedAt = performance.now()
  const screen = createScreen(rows)
  const decoder = new StringDecoder("utf8")
  const listeners = new Set()
  const exited = new Promise((resolve) => child.on("exit", resolve))
  child.stdout.on("data", (chunk) => {
    screen.write(decoder.write(chunk))
    for (const listener of listeners) listener()
  })

  const text = () => screen.lines().join("\n")
  const waitFor = (predicate, label = "screen", timeout = 10_000) =>
    new Promise((resolve, reject) => {
      const check = () => {
        if (!predicate(text())) return
        clearTimeout(timer)
        clearInterval(poll)
        listeners.delete(check)
        resolve(performance.now() - startedAt)
      }
      // Not everything waited for shows on screen: some of it is on disk.
      const poll = setInterval(check, 20)
      const timer = setTimeout(() => {
        clearInterval(poll)
        listeners.delete(check)
        reject(new Error(`timed out waiting for ${label}:\n${text()}`))
      }, timeout)
      listeners.add(check)
      check()
    })
  // Settled means no output for a while, longer than Ink's frame interval.
  const settle = (quiet = 120) =>
    new Promise((resolve) => {
      let timer
      const done = () => {
        listeners.delete(restart)
        resolve()
      }
      const restart = () => {
        clearTimeout(timer)
        timer = setTimeout(done, quiet)
      }
      listeners.add(restart)
      restart()
    })

  return {
    ...screen,
    text,
    startedAt,
    waitFor,
    settle,
    onOutput: (listener) => listeners.add(listener),
    send: (keys) => child.stdin.write(keys),
    press: async (keys) => {
      child.stdin.write(keys)
      await settle()
    },
    selectedRow: () => screen.lines().find((row) => /^\s*[›❯]/.test(row)) ?? "",
    close: async () => {
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {}
      await exited
    },
  }
}
