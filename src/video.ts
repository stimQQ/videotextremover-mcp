import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import { BOX_PAD, MAX_BYTES, MAX_DURATION_MS, MIN_BOX } from './config.js'

// Everything done to the user's video on their own computer, with ffmpeg:
// read its length and size, take frames for the agent to look at, and draw the
// boxes that will be erased on a frame so the user can check them before any
// credit is spent. Nothing here is uploaded.

// ffmpeg-static downloads its binary in an install script, which installers that skip scripts (pnpm dlx, --ignore-scripts)
// never run: then use the ffmpeg on PATH.
const bundled = ffmpegStatic as unknown as string | null
const FFMPEG = process.env.FFMPEG_PATH || (bundled && existsSync(bundled) ? bundled : 'ffmpeg')

function ffmpeg(args: string[], timeoutMs = 120_000): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let err = ''
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs)
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-20_000)))
    p.on('error', (e) => {
      clearTimeout(timer)
      reject(new Error(`Could not run ffmpeg (${e.message}). Install ffmpeg, or set FFMPEG_PATH to an ffmpeg binary.`))
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(out), stderr: err })
    })
  })
}

export interface LocalVideo {
  path: string
  name: string
  mime: 'video/mp4' | 'video/quicktime'
  size: number
  durationMs: number
  /** As the video is shown (phone videos with a rotation flag are swapped). */
  width: number
  height: number
}

/** Opens the file, checks it against the website's limits and reads its length and frame size. */
export async function readVideo(path: string): Promise<LocalVideo> {
  const ext = extname(path).toLowerCase()
  const mime = ext === '.mp4' || ext === '.m4v' ? 'video/mp4' : ext === '.mov' ? 'video/quicktime' : null
  let size: number
  try {
    const s = await stat(path)
    if (!s.isFile()) throw new Error()
    size = s.size
  } catch {
    throw new Error(`No video file at ${path}. Give the full path to an MP4 or MOV file.`)
  }
  if (!mime) throw new Error('Use an MP4 or MOV video. Other formats are not supported yet; convert it to MP4 first.')
  if (size > MAX_BYTES) throw new Error(`This file is ${(size / 1024 / 1024).toFixed(0)} MB. Use a video under 500 MB.`)

  const { stderr } = await ffmpeg(['-i', path])
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr)
  const v = /Stream #\d+:\d+[^\n]*?: Video: [^\n]*?(\d{2,5})x(\d{2,5})/.exec(stderr)
  if (!d || !v) throw new Error('This video could not be read. Export it again as MP4 (H.264) and retry.')
  const durationMs = Math.round((Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 1000)
  if (!durationMs) throw new Error('This video could not be read. Export it again as MP4 (H.264) and retry.')
  const rotation = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(stderr) ?? /rotate\s*:\s*(-?\d+)/.exec(stderr)
  const turned = rotation ? Math.abs(Math.round(Number(rotation[1]))) % 180 === 90 : false
  const [w, h] = [Number(v[1]), Number(v[2])]
  return { path, name: basename(path), mime, size, durationMs, width: turned ? h : w, height: turned ? w : h }
}

export const checkLength = (v: LocalVideo) => {
  if (v.durationMs > MAX_DURATION_MS) throw new Error(`This video is ${clock(v.durationMs)} long. Use one of 10 minutes or less, or trim it first.`)
}

/** A box as the agent gives it: percent of the frame from the top-left corner. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** A normalized box (fractions of width and height), as the model takes it. */
export interface Region {
  topLeftX: number
  topLeftY: number
  bottomRightX: number
  bottomRightY: number
}

const clamp = (n: number) => Math.min(1, Math.max(0, n))
const round = (n: number) => +n.toFixed(4)

/**
 * The box that is actually sent: the drawn box with 20% of its width and height added on each side (1.4 times as
 * wide and as tall), clipped to the frame, the same as the website does (a box cut tight to the letters can come
 * back unchanged).
 */
export function toRegion(b: Box): Region {
  const x1 = clamp(b.left / 100)
  const y1 = clamp(b.top / 100)
  const x2 = clamp((b.left + b.width) / 100)
  const y2 = clamp((b.top + b.height) / 100)
  if (x2 - x1 < MIN_BOX || y2 - y1 < MIN_BOX) throw new Error(`A box is too small (${b.width}% x ${b.height}%). Make each box at least 2% wide and tall.`)
  const dx = (x2 - x1) * BOX_PAD
  const dy = (y2 - y1) * BOX_PAD
  return { topLeftX: round(clamp(x1 - dx)), topLeftY: round(clamp(y1 - dy)), bottomRightX: round(clamp(x2 + dx)), bottomRightY: round(clamp(y2 + dy)) }
}

export const regionText = (r: Region) =>
  `left ${(r.topLeftX * 100).toFixed(1)}%, top ${(r.topLeftY * 100).toFixed(1)}%, width ${((r.bottomRightX - r.topLeftX) * 100).toFixed(1)}%, height ${((r.bottomRightY - r.topLeftY) * 100).toFixed(1)}%`

const GRID = 'drawgrid=w=iw/10:h=ih/10:t=3:c=black@0.45,drawgrid=w=iw/10:h=ih/10:t=1:c=white@0.85'

const drawRegion = (r: Region) => {
  const geo = `x=iw*${r.topLeftX}:y=ih*${r.topLeftY}:w=iw*${round(r.bottomRightX - r.topLeftX)}:h=ih*${round(r.bottomRightY - r.topLeftY)}`
  return `drawbox=${geo}:color=red@0.3:t=fill,drawbox=${geo}:color=red@0.95:t=4`
}

/**
 * One frame as a JPEG, at most `maxSide` pixels on its longer side. With `grid`, lines every 10% of the width and
 * height; with `regions`, those areas shaded red, exactly as they will be erased.
 */
export async function frame(v: LocalVideo, atMs: number, opts: { maxSide?: number; grid?: boolean; regions?: Region[] } = {}): Promise<Buffer> {
  const at = Math.max(0, Math.min(atMs, v.durationMs - 100)) / 1000
  const side = opts.maxSide ?? 1280
  const filters = [`scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`]
  if (opts.grid) filters.push(GRID)
  for (const r of opts.regions ?? []) filters.push(drawRegion(r))
  const { code, stdout, stderr } = await ffmpeg(['-loglevel', 'error', '-ss', at.toFixed(3), '-i', v.path, '-frames:v', '1', '-vf', filters.join(','), '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1'])
  if (code !== 0 || !stdout.length) throw new Error(`Could not take a frame at ${clock(at * 1000)}. ${stderr.trim().split('\n').pop() ?? ''}`.trim())
  return stdout
}

/** `count` frames spread over the video, tiled into one image, 3 per row; times are where each was taken. */
export async function contactSheet(v: LocalVideo, count = 6): Promise<{ image: Buffer; timesMs: number[] }> {
  const timesMs = Array.from({ length: count }, (_, i) => Math.round(((i + 0.5) / count) * v.durationMs))
  const dir = await mkdtemp(join(tmpdir(), 'vtr-mcp-'))
  try {
    for (const [i, t] of timesMs.entries()) await writeFile(join(dir, `f${String(i).padStart(2, '0')}.jpg`), await frame(v, t, { maxSide: 480 }))
    const rows = Math.ceil(count / 3)
    const { code, stdout } = await ffmpeg(['-loglevel', 'error', '-start_number', '0', '-i', join(dir, 'f%02d.jpg'), '-vf', `tile=3x${rows}:padding=8:margin=8:color=white`, '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1'])
    if (code !== 0 || !stdout.length) {
      // Fall back to the first frame alone rather than failing the whole inspection.
      return { image: await readFile(join(dir, 'f00.jpg')), timesMs: timesMs.slice(0, 1) }
    }
    return { image: stdout, timesMs }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export const clock = (ms: number) => {
  const s = Math.max(0, ms) / 1000
  const m = Math.floor(s / 60)
  const rest = s - m * 60
  return `${m}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`
}
