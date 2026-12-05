import { createReadStream } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { APP_KEY, CREDIT_ASSET, DOWNLOAD_ASSET, HUB_URL, UPLOAD_PURPOSE, VERSION, links } from './config.js'
import { fetch } from './net.js'

// Calls to backend-hub, the same backend and account as videotextremover.ai.
// Errors are RFC 9457 problem documents with a stable `code`; the hub's
// `detail` is not written for end users, so every message here comes from the
// code, worded like the website's (web/lib/hub/errors.ts).

export class HubError extends Error {
  readonly status: number
  readonly code: string
  readonly params: Record<string, unknown>

  constructor(status: number, body: { code?: string; params?: Record<string, unknown> }) {
    const code = body.code || `http.${status}`
    super(messageFor(code, status))
    this.name = 'HubError'
    this.status = status
    this.code = code
    this.params = body.params ?? {}
  }
}

const MESSAGES: Record<string, string> = {
  'credits.insufficient': `There are not enough seconds of credit on the account for this. Buy more at ${links.pricing}.`,
  'credits.key_spend_limit': 'This connection has reached its spending limit.',
  'jobs.too_many_active': 'You already have videos processing (2 at a time). Wait for one to finish, then start the next.',
  'jobs.not_found': 'That task could not be found on this account.',
  'jobs.invalid_units': 'This part is too long. Choose a part of 10 minutes or less.',
  'jobs.input_too_large': 'Too many boxes. Use at most 6.',
  'jobs.file_not_ready': 'The video is still being checked. Try again in a moment.',
  'jobs.invalid_input': 'The uploaded video could not be found. Try again.',
  'jobs.not_cancelable': 'This task has already started and cannot be canceled. You are only charged if it succeeds.',
  'files.too_large': 'That video is too large. Use one under 500 MB.',
  'files.mime_not_allowed': 'Use an MP4 or MOV video.',
  'files.upload_missing': 'The upload did not finish. Try again.',
  'files.size_mismatch': 'The upload did not finish. Try again.',
  'files.not_ready': 'The video is still being checked. Try again in a moment.',
  'files.not_found': 'The uploaded video could not be found. Try again.',
  'files.clip_invalid': 'That part of the video cannot be cut. Choose at least one second inside the video, shorter than the whole video.',
  'device.expired': 'The sign-in code expired before it was approved. Call connect again.',
  'device.not_found': 'The sign-in code expired before it was approved. Call connect again.',
}

function messageFor(code: string, status: number): string {
  if (MESSAGES[code]) return MESSAGES[code]
  if (status === 401 || code.startsWith('auth.')) return 'The connection to VideoTextRemover has ended (signed out on the website, or the key was revoked). Call connect to sign in again.'
  if (status === 429) return 'Too many requests. Try again in a moment.'
  if (status >= 500) return 'VideoTextRemover is having trouble right now. Try again in a minute.'
  return `Something went wrong (${code}). Try again.`
}

/** How a text removal task can end (set by the hub's executor). */
const JOB_ERRORS: Record<string, string> = {
  invalid_input: 'This video could not be processed. Try an MP4 or MOV file with clear, readable text.',
  upstream_error: 'The AI model could not process this video right now.',
  internal_error: 'Something went wrong on our side while processing this video.',
  timeout: 'Processing took too long and was stopped.',
  run_timeout: 'Processing took too long and was stopped.',
  queue_timeout: 'The service was too busy to start this video. Try again in a few minutes.',
  lease_expired: 'Processing was interrupted.',
  canceled: 'This task was canceled before it started.',
}

export const jobErrorMessage = (error: { code?: string } | null | undefined) => `${(error?.code && JOB_ERRORS[error.code]) || 'Processing failed.'} You were not charged for it.`

export const isSignedOut = (e: unknown) => e instanceof HubError && (e.status === 401 || e.code.startsWith('auth.'))

type Opts = { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; key?: string | null; idempotencyKey?: string }

export async function hub<T>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-App-Key': APP_KEY, 'X-Locale': 'en', 'User-Agent': `videotextremover-mcp/${VERSION}` }
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.key) headers.Authorization = `Bearer ${opts.key}`
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey
  let res: Awaited<ReturnType<typeof fetch>>
  try {
    res = await fetch(`${HUB_URL}/v1${path}`, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
  } catch {
    throw new Error('Could not reach VideoTextRemover. Check the internet connection and try again.')
  }
  if (!res.ok) throw new HubError(res.status, ((await res.json().catch(() => ({}))) ?? {}) as { code?: string })
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

// ---------- signing in (device authorization) ----------

export interface Grant {
  deviceCode: string
  userCode: string
  url: string
  expiresAt: number
  intervalMs: number
}

export async function startSignIn(clientName: string): Promise<Grant> {
  const r = await hub<{ device_code: string; user_code: string; expires_in?: number; interval?: number }>('/device/authorize', { method: 'POST', body: { client_name: clientName } })
  return { deviceCode: r.device_code, userCode: r.user_code, url: links.connect(r.user_code), expiresAt: Date.now() + (r.expires_in ?? 600) * 1000, intervalMs: Math.max(2, r.interval ?? 3) * 1000 }
}

/** The new API key once the code is approved; null while it is still waiting. */
export async function collectKey(grant: Grant): Promise<string | null> {
  try {
    return (await hub<{ api_key?: string }>('/device/token', { method: 'POST', body: { device_code: grant.deviceCode } })).api_key ?? null
  } catch (e) {
    if (e instanceof HubError && (e.code === 'device.authorization_pending' || e.status === 428 || e.status === 429)) return null
    throw e
  }
}

// ---------- account ----------

export interface Account {
  name: string
  email: string
  /** Seconds of credit that can be spent now (1 credit = 1 second of video). */
  seconds: number
  /** Free downloads left today. */
  downloads: number
}

interface Balance {
  asset: string
  available: number
}

export async function getAccount(key: string): Promise<Account> {
  const [me, wallet] = await Promise.all([hub<{ email?: string; display_name?: string }>('/me', { key }), hub<{ balances: Balance[] }>('/wallet', { key })])
  const available = (asset: string) => wallet.balances.find((b) => b.asset === asset)?.available ?? 0
  return { name: me.display_name || me.email?.split('@')[0] || 'Your account', email: me.email ?? '', seconds: available(CREDIT_ASSET), downloads: available(DOWNLOAD_ASSET) }
}

// ---------- files ----------

export interface HubFile {
  id: string
  status: 'pending' | 'uploaded' | 'processing' | 'ready' | 'failed' | 'quarantined' | 'expired' | 'deleted'
  duration_ms?: number | null
  width: number | null
  height: number | null
}

/** Upload a local video straight to storage (presigned PUT) and tell the hub it is there. */
export async function uploadVideo(key: string, file: { path: string; size: number; mime: string; name: string }, onProgress: (fraction: number) => void): Promise<string> {
  const up = await hub<{ file_id: string; upload: { method: string; url: string; headers: Record<string, string> } }>('/files', {
    method: 'POST',
    key,
    body: { purpose: UPLOAD_PURPOSE, mime: file.mime, size_bytes: file.size, filename: file.name.slice(0, 200) },
  })
  await putFile(up.upload.url, up.upload.method, up.upload.headers, file.path, file.size, onProgress)
  await hub(`/files/${up.file_id}/complete`, { method: 'POST', key })
  return up.file_id
}

/** PUT a file from disk with a known length (fetch cannot stream a body with Content-Length set). */
function putFile(url: string, method: string, headers: Record<string, string>, path: string, size: number, onProgress: (fraction: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const u = new URL(url)
    const send = u.protocol === 'http:' ? httpRequest : httpsRequest
    const req = send(u, { method: method || 'PUT', headers: { ...headers, 'Content-Length': String(size) } }, (res) => {
      res.resume()
      res.on('end', () => (res.statusCode && res.statusCode < 300 ? resolve() : reject(new Error(`The upload failed (HTTP ${res.statusCode}). Try again.`))))
    })
    req.on('error', (e) => reject(new Error(`The upload failed (${e.message}). Check the connection and try again.`)))
    const stream = createReadStream(path)
    let sent = 0
    stream.on('data', (chunk) => {
      sent += chunk.length
      onProgress(sent / size)
    })
    stream.on('error', (e) => {
      req.destroy()
      reject(e)
    })
    stream.pipe(req)
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Wait until the hub has checked and measured the file (ffprobe in its media worker). */
export async function waitReady(key: string, fileId: string, maxMs = 15 * 60_000): Promise<HubFile> {
  const started = Date.now()
  for (let delay = 1500; ; delay = Math.min(delay * 1.3, 5000)) {
    const f = await hub<HubFile>(`/files/${fileId}`, { key })
    if (f.status === 'ready') return f
    if (f.status === 'failed' || f.status === 'quarantined') throw new Error('This video could not be read. Export it again as MP4 (H.264) and retry.')
    if (f.status === 'expired' || f.status === 'deleted') throw new Error('This upload has expired. Try again.')
    if (Date.now() - started > maxMs) throw new Error('Checking the video is taking too long. Try again in a few minutes.')
    await sleep(delay)
  }
}

/** Cut a ready video to [start_ms, end_ms): a new file, processed and measured like an upload. */
export const createClip = (key: string, fileId: string, startMs: number, endMs: number, idempotencyKey: string) =>
  hub<HubFile>(`/files/${fileId}/clips`, { method: 'POST', key, body: { start_ms: Math.round(startMs), end_ms: Math.round(endMs) }, idempotencyKey })

// ---------- jobs ----------

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'

export interface Job {
  id: string
  type: string
  status: JobStatus
  output: { outputs?: { file_id: string; width: number | null; height: number | null }[]; result?: unknown } | null
  error: { code?: string; message?: string } | null
  cost: { asset: string; held: number | null; charged: number | null } | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  /** Short-lived download URLs, only on GET /v1/jobs/{id} after success. */
  outputs?: { file_id: string; url: string; mime: string; size_bytes?: number }[]
}

export const createJob = (key: string, type: string, input: Record<string, unknown>, idempotencyKey: string) => hub<Job>('/jobs', { method: 'POST', key, body: { type, input }, idempotencyKey })
export const getJob = (key: string, id: string) => hub<Job>(`/jobs/${encodeURIComponent(id)}`, { key })
export const cancelJob = (key: string, id: string) => hub<Job>(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', key })
export const listJobs = (key: string, limit: number) => hub<{ items: Job[] }>(`/jobs?limit=${limit}`, { key })

export const TERMINAL: JobStatus[] = ['succeeded', 'failed', 'canceled']
