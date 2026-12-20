import { execFileSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

// Everything the app could launch. None of it may reach the real machine from a
// test: a key press must never open a window, a session, or bin a real file.
const STUBBED = ["open", "xdg-open", "osascript", "claude", "trash"]

const toProjectDirName = (path) => path.replace(/[^a-zA-Z0-9]/g, "-")

export const line = (value) => `${JSON.stringify(value)}\n`
export const userLine = (content) =>
  line({ type: "user", message: { role: "user", content } })
export const titleLine = (customTitle) =>
  line({ type: "custom-title", customTitle })

export const createSandbox = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "claude-sessions-")))
  const bin = join(home, "stub-bin")
  const callsFile = join(home, "calls.log")
  const projectsDir = join(home, ".claude", "projects")
  mkdirSync(bin)
  mkdirSync(projectsDir, { recursive: true })
  for (const name of STUBBED) {
    const body =
      name === "trash"
        ? `case "$1" in "${home}"/*) ;; *) exit 1 ;; esac\nmkdir -p "${home}/binned"\nmv "$1" "${home}/binned/"`
        : "exit 0"
    const path = join(bin, name)
    writeFileSync(
      path,
      `#!/bin/sh\nprintf '%s\\t%s\\t%s\\n' "${name}" "$(pwd -P)" "$*" >> "${callsFile}"\n${body}\n`,
    )
    chmodSync(path, 0o755)
  }

  const env = {
    HOME: home,
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
  }
  for (const name of STUBBED) {
    const resolved = execFileSync("/bin/sh", ["-c", `command -v ${name}`], {
      env,
      encoding: "utf8",
    }).trim()
    if (resolved !== join(bin, name))
      throw new Error(`${name} resolves to ${resolved}, not to its stub`)
  }

  const registered = {}
  const saveRegistry = () =>
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ projects: registered }),
    )
  saveRegistry()

  const calls = (name) =>
    existsSync(callsFile)
      ? readFileSync(callsFile, "utf8")
          .replace(/\n$/, "")
          .split("\n")
          .map((entry) => entry.split("\t"))
          .filter(([called]) => called === name)
          .map(([, cwd, args]) => ({ cwd, args }))
      : []

  return {
    home,
    env,
    projectsDir,
    historyDir: (cwd) => join(projectsDir, toProjectDirName(cwd)),
    register: (cwd, { exists = true, history = true } = {}) => {
      registered[cwd] = {}
      if (exists) mkdirSync(cwd, { recursive: true })
      if (history)
        mkdirSync(join(projectsDir, toProjectDirName(cwd)), {
          recursive: true,
        })
      saveRegistry()
    },
    writeSession: (cwd, sessionId, content, ageSeconds = 0) => {
      const dir = join(projectsDir, toProjectDirName(cwd))
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `${sessionId}.jsonl`)
      writeFileSync(path, content)
      const time = Date.now() / 1000 - ageSeconds
      utimesSync(path, time, time)
      return path
    },
    registry: () =>
      Object.keys(
        JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).projects,
      ),
    calls: (name) => calls(name).map(({ args }) => args),
    // Where each `claude` was started, and how.
    launches: () => calls("claude"),
    dispose: () => rmSync(home, { recursive: true, force: true }),
  }
}
