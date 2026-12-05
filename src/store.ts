import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

// What this server keeps on the user's computer: the API key the website issued
// when they approved the connection, and which local file each text removal
// task came from (so its result lands next to the original). Both live in the
// user's config folder, readable only by them.

const dir = () =>
  process.env.VTR_CONFIG_DIR ||
  (process.platform === 'win32' ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'videotextremover') : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'videotextremover'))

const credentialsFile = () => join(dir(), 'credentials.json')
const tasksFile = () => join(dir(), 'tasks.json')

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return null
  }
}

async function writeJson(path: string, value: unknown) {
  await mkdir(dir(), { recursive: true, mode: 0o700 })
  await writeFile(path, JSON.stringify(value, null, 2), { mode: 0o600 })
}

/** VIDEOTEXTREMOVER_API_KEY wins over the saved key, for setups that manage secrets themselves. */
export async function loadKey(): Promise<string | null> {
  const env = process.env.VIDEOTEXTREMOVER_API_KEY?.trim()
  if (env) return env
  const saved = await readJson<{ api_key?: unknown }>(credentialsFile())
  return typeof saved?.api_key === 'string' ? saved.api_key : null
}

export const saveKey = (key: string) => writeJson(credentialsFile(), { api_key: key, saved_at: new Date().toISOString() })
export const forgetKey = () => rm(credentialsFile(), { force: true })
export const keyFromEnv = () => Boolean(process.env.VIDEOTEXTREMOVER_API_KEY?.trim())

export interface TaskRecord {
  source: string
  startMs: number
  endMs: number
  mode: string
  /** False when only a part was processed (records from 0.1.0 have no value). */
  whole?: boolean
  createdAt: string
  /** Where the result was saved, once it was. */
  savedTo?: string
}

type Tasks = Record<string, TaskRecord>

export async function rememberTask(id: string, record: TaskRecord) {
  const tasks = (await readJson<Tasks>(tasksFile())) ?? {}
  tasks[id] = record
  // Results are deleted after 7 days, so older records only take space.
  const cutoff = Date.now() - 30 * 86_400_000
  for (const [k, v] of Object.entries(tasks)) if (Date.parse(v.createdAt) < cutoff) delete tasks[k]
  await writeJson(tasksFile(), tasks)
}

export async function taskRecord(id: string): Promise<TaskRecord | null> {
  return (await readJson<Tasks>(tasksFile()))?.[id] ?? null
}

export async function markSaved(id: string, path: string) {
  const tasks = (await readJson<Tasks>(tasksFile())) ?? {}
  if (!tasks[id]) return
  tasks[id].savedTo = path
  await writeJson(tasksFile(), tasks)
}
