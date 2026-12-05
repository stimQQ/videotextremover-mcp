import { createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { fetch } from './net.js'

// Saving files on the user's computer: a finished text removal, and the files a
// downloader found. Nothing is ever overwritten; a name that is taken gets
// " (2)", " (3)" and so on.

export const defaultFolder = () => process.env.VTR_DOWNLOAD_DIR || join(homedir(), 'Downloads', 'VideoTextRemover')

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  )

export async function freePath(path: string): Promise<string> {
  if (!(await exists(path))) return path
  const ext = extname(path)
  const stem = path.slice(0, path.length - ext.length)
  for (let i = 2; ; i++) {
    const p = `${stem} (${i})${ext}`
    if (!(await exists(p))) return p
  }
}

const EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/aac': '.aac',
}

const extFor = (contentType: string | null, url: string, fallback: string) => {
  const known = contentType && EXT[contentType.split(';')[0].trim().toLowerCase()]
  if (known) return known
  const fromUrl = extname(new URL(url).pathname).toLowerCase()
  return /^\.(mp4|mov|webm|jpe?g|png|webp|gif|m4a|mp3|aac)$/.test(fromUrl) ? fromUrl.replace('.jpeg', '.jpg') : fallback
}

// The platforms' file hosts refuse some requests that do not look like a browser's; no referrer is sent, as on
// the website, where the links open in a new tab.
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * Download `url` into `folder` as `stem` plus the extension its type calls for (or `fallbackExt`); returns the path
 * and size. Written to a .part file first, so a broken download never looks like a finished one.
 */
export async function download(url: string, folder: string, stem: string, fallbackExt: string): Promise<{ path: string; bytes: number }> {
  const res = await fetch(url, { headers: { 'User-Agent': BROWSER_UA, Accept: '*/*' }, redirect: 'follow' }).catch(() => null)
  if (!res || !res.ok || !res.body) throw new Error(`The file could not be downloaded${res ? ` (HTTP ${res.status})` : ''}. The link may have expired; try again.`)
  await mkdir(folder, { recursive: true })
  const path = await freePath(join(folder, `${stem}${extFor(res.headers.get('content-type'), url, fallbackExt)}`))
  const part = `${path}.part`
  let bytes = 0
  try {
    const body = Readable.fromWeb(res.body as unknown as ReadableStream<Uint8Array>)
    body.on('data', (c: Buffer) => (bytes += c.length))
    await pipeline(body, createWriteStream(part))
    await rename(part, path)
  } catch (e) {
    await rm(part, { force: true })
    throw new Error(`The download stopped before it finished (${(e as Error).message}). Try again.`)
  }
  return { path, bytes }
}

/** "0m04s" */
const stamp = (ms: number) => {
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

/**
 * The result of a text removal: next to the original as "<name>-no-text.mp4" unless the user named a path. The result
 * of a part holds only that part, so its name says which: "<name>-no-text-0m04s-0m07s.mp4".
 */
export async function resultPath(saveTo: string | undefined, source: string | undefined, taskId: string, part?: { startMs: number; endMs: number }): Promise<{ folder: string; stem: string }> {
  if (saveTo) {
    const ext = extname(saveTo)
    const isFile = Boolean(ext)
    const folder = isFile ? dirname(saveTo) : saveTo
    const stem = isFile ? saveTo.slice(dirname(saveTo).length + 1, saveTo.length - ext.length) : `video-${taskId.slice(0, 8)}-no-text`
    return { folder, stem }
  }
  if (source) {
    const ext = extname(source)
    const range = part ? `-${stamp(part.startMs)}-${stamp(part.endMs)}` : ''
    return { folder: dirname(source), stem: `${source.slice(dirname(source).length + 1, source.length - ext.length)}-no-text${range}` }
  }
  return { folder: defaultFolder(), stem: `video-${taskId.slice(0, 8)}-no-text` }
}

export const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`
