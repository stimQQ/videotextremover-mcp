#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { CallToolResult, ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { DAILY_DOWNLOADS, DOWNLOAD_COST, ERASE_JOB, MAX_BOXES, MIN_CLIP_MS, PAID_DOWNLOAD_CREDITS, RESULT_RETENTION_DAYS, VERSION, costOf, links } from './config.js'
import { HubError, TERMINAL, cancelJob, collectKey, createClip, createJob, getAccount, getJob, isSignedOut, jobErrorMessage, listJobs, startSignIn, uploadVideo, waitReady, type Account, type Grant, type Job } from './hub.js'
import { SUPPORTED, bestVideo, classify, isPost, isProfile, plainText, type Media, type Post } from './links.js'
import { defaultFolder, download, mb, resultPath } from './save.js'
import { forgetKey, keyFromEnv, loadKey, markSaved, rememberTask, saveKey, taskRecord } from './store.js'
import { checkLength, clock, contactSheet, frame, readVideo, regionText, toRegion, type Box } from './video.js'

// The VideoTextRemover MCP server (owner 2026-10-30): the website's text
// remover and video downloaders as tools for Claude, Cursor and other AI apps,
// on the user's own videotextremover.ai account. It runs on the user's
// computer, so it reads their videos directly: frames and box previews are
// made locally with ffmpeg, and only the video itself is uploaded.

const INSTRUCTIONS = `VideoTextRemover removes burned-in subtitles, captions and other on-screen text from videos with AI (MP4 or MOV, up to 500 MB and 10 minutes; the result keeps the resolution, up to 1080p), and downloads public TikTok, Instagram, Pinterest and X videos. It works on the user's videotextremover.ai account: 1 second of video costs 1 credit; failed tasks are not charged.

Removing text:
1. inspect_video shows the length, the cost and frames from the video.
2. Agree on a mode with the user. select_area erases everything inside boxes (best for text that stays in one place, the most predictable). subtitles finds subtitle and caption lines on its own, even when they move. all_text also finds titles, labels and timestamps. In subtitles and all_text, optional boxes limit where text is looked for.
3. When boxes are used: call video_frame with grid at a moment the text is visible, work out boxes in percent of the frame, then call video_frame again with those boxes and show the user the red areas (already enlarged 1.4 times, which is what gets erased). Boxes cover the same spot for the whole part processed.
4. Before remove_text, tell the user the mode, the part, the cost in seconds and that it takes 10 minutes or more (about 10 to 14 minutes per 30 seconds), and wait for their OK. A started task cannot be canceled.
5. Later, get_task saves the result next to the original.

Downloading: download_video saves a post's video, images and sound (or a public profile's latest posts). Free downloads (${DAILY_DOWNLOADS} a day) are given on days the user signs in on videotextremover.ai; otherwise each download uses ${PAID_DOWNLOAD_CREDITS} second of credit, and only with use_credit after the user agrees.

Only process videos the user owns or may use. The Terms do not allow removing watermarks, logos or credits that identify a video's owner.`

const server = new McpServer({ name: 'videotextremover', version: VERSION }, { instructions: INSTRUCTIONS })

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
const fail = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }], isError: true })
const image = (buf: Buffer) => ({ type: 'image' as const, data: buf.toString('base64'), mimeType: 'image/jpeg' })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const absolute = (p: string) => (isAbsolute(p) ? p : resolve(process.cwd(), p))
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** Every tool reports failures as a tool error with a message the agent can pass on, never a crash. */
function tool<A>(fn: (args: A, extra: Extra) => Promise<CallToolResult>) {
  return async (args: A, extra: Extra): Promise<CallToolResult> => {
    try {
      return await fn(args, extra)
    } catch (e) {
      if (isSignedOut(e) && !keyFromEnv()) await forgetKey()
      return fail(e instanceof Error ? e.message : String(e))
    }
  }
}

function progress(extra: Extra) {
  const token = extra._meta?.progressToken
  return (done: number, total: number, message: string) => {
    if (token === undefined) return
    void extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } }).catch(() => {})
  }
}

// ---------- signing in ----------

let pending: { grant: Grant; done: Promise<string | null> } | null = null

/** Poll for the key until the code is approved or expires; the key is saved as soon as it arrives. */
async function watch(grant: Grant): Promise<string | null> {
  while (Date.now() < grant.expiresAt) {
    await sleep(grant.intervalMs)
    try {
      const key = await collectKey(grant)
      if (key) {
        await saveKey(key)
        return key
      }
    } catch (e) {
      if (e instanceof HubError) return null // expired or already used
    }
  }
  return null
}

function openBrowser(url: string) {
  if (process.env.VTR_NO_BROWSER) return
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]]
  try {
    spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  } catch {}
}

const APPS: Record<string, string> = { 'claude-code': 'Claude Code', 'claude-ai': 'Claude', cursor: 'Cursor', 'cursor-vscode': 'Cursor', windsurf: 'Windsurf', 'Visual Studio Code': 'VS Code', codex: 'Codex' }

const clientName = () => {
  const app = server.server.getClientVersion()?.name
  return app ? `VideoTextRemover MCP (${APPS[app] ?? app})` : 'VideoTextRemover MCP'
}

class NotConnected extends Error {}

async function requireKey(): Promise<string> {
  const key = await loadKey()
  if (!key) throw new NotConnected('Not connected to VideoTextRemover yet. Call connect first: it opens the browser, where the user signs in with Google and clicks Approve.')
  return key
}

const accountLine = (a: Account) => `Signed in as ${a.name}${a.email ? ` (${a.email})` : ''}. ${plural(a.seconds, 'second')} of credit left (1 second of video = 1 credit), ${plural(a.downloads, 'free download')} left.`

server.registerTool(
  'connect',
  {
    title: 'Connect to VideoTextRemover',
    description:
      "Sign in to the user's videotextremover.ai account; needed once before removing text or downloading. Opens the browser at videotextremover.ai/connect with a one-time code: the user signs in with Google (an account is created on the spot) and clicks Approve. Waits about a minute for that; if it is not approved yet, tell the user and call connect again afterwards.",
    inputSchema: {},
    annotations: { openWorldHint: true },
  },
  tool(async () => {
    const existing = await loadKey()
    if (existing) {
      try {
        return text(`Already connected. ${accountLine(await getAccount(existing))}`)
      } catch (e) {
        if (!isSignedOut(e)) throw e
        if (keyFromEnv()) return fail('The key in VIDEOTEXTREMOVER_API_KEY no longer works. Remove it from the MCP settings, then call connect.')
        await forgetKey()
      }
    }
    if (!pending || pending.grant.expiresAt - Date.now() < 60_000) {
      const grant = await startSignIn(clientName())
      pending = { grant, done: watch(grant) }
      openBrowser(grant.url)
    }
    const { grant, done } = pending
    const key = await Promise.race([done, sleep(55_000).then(() => undefined)])
    if (key) {
      pending = null
      return text(`Connected. ${accountLine(await getAccount(key))}`)
    }
    if (key === null) {
      pending = null
      return fail('The sign-in code expired before it was approved. Call connect again for a new one.')
    }
    return text(
      `Waiting for approval. The browser should show ${grant.url}; if it did not open, open that address. The user signs in with Google and clicks Approve; the code on the page should read ${grant.userCode}. Call connect again once they have approved (the code is valid for ${Math.max(1, Math.round((grant.expiresAt - Date.now()) / 60_000))} more minutes).`,
    )
  }),
)

server.registerTool(
  'account',
  {
    title: 'Account and balance',
    description: 'Show the connected videotextremover.ai account: seconds of credit left (1 second of video = 1 credit) and free downloads left today, with where to buy more.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  tool(async () => {
    const a = await getAccount(await requireKey())
    return text(
      `${accountLine(a)}\nFree downloads are added on days the user signs in on videotextremover.ai; after that each download uses ${PAID_DOWNLOAD_CREDITS} second of credit. Plans and credit packs: ${links.pricing} (packs start at 100 seconds). Tasks from the last ${RESULT_RETENTION_DAYS} days: ${links.tasks}.`,
    )
  }),
)

server.registerTool(
  'disconnect',
  {
    title: 'Disconnect',
    description: 'Sign out of VideoTextRemover on this computer by deleting the saved key.',
    inputSchema: {},
    annotations: { destructiveHint: false, idempotentHint: true },
  },
  tool(async () => {
    if (keyFromEnv()) return text('This server uses the key in VIDEOTEXTREMOVER_API_KEY. Remove it from the MCP settings to disconnect.')
    await forgetKey()
    pending = null
    return text(`Disconnected on this computer. To revoke the key itself, sign this app out under Connected AI apps at ${links.account}.`)
  }),
)

// ---------- removing text ----------

const fileArg = z.string().describe('Full path to the video on this computer (MP4 or MOV)')
const boxesArg = z
  .array(
    z.object({
      left: z.number().min(0).max(100).describe('Distance from the left edge, in percent of the frame width'),
      top: z.number().min(0).max(100).describe('Distance from the top edge, in percent of the frame height'),
      width: z.number().gt(0).max(100).describe('Width in percent of the frame width'),
      height: z.number().gt(0).max(100).describe('Height in percent of the frame height'),
    }),
  )
  .max(MAX_BOXES)

server.registerTool(
  'inspect_video',
  {
    title: 'Inspect a video',
    description:
      'Read a local video before removing text: its length, frame size and file size, what processing the whole video would cost in seconds of credit, and 6 frames spread over it (left to right, top to bottom) to see where the text is. Works without signing in; nothing is uploaded.',
    inputSchema: { file: fileArg },
    annotations: { readOnlyHint: true },
  },
  tool(async ({ file }: { file: string }) => {
    const v = await readVideo(absolute(file))
    const tooLong = v.durationMs > 10 * 60_000
    const sheet = await contactSheet(v)
    const key = await loadKey()
    const account = key ? await getAccount(key).catch(() => null) : null
    const lines = [
      `${v.name}: ${clock(v.durationMs)} long, ${v.width}x${v.height}, ${mb(v.size)}.`,
      tooLong
        ? 'Too long: videos must be 10 minutes or less. Trim it first (for example with ffmpeg) and inspect the shorter copy.'
        : `Processing the whole video uses ${plural(costOf(0, v.durationMs), 'second')} of credit; a shorter part (start_seconds / end_seconds) uses less.`,
      account ? accountLine(account) : 'Not connected yet: call connect before remove_text.',
      `Frames, left to right and top to bottom, at ${sheet.timesMs.map((t) => clock(t)).join(', ')}.`,
      'Next: agree on a mode with the user (select_area, subtitles or all_text). For boxes, call video_frame with grid at a moment the text shows.',
    ]
    return { content: [{ type: 'text', text: lines.join('\n') }, image(sheet.image)] }
  }),
)

server.registerTool(
  'video_frame',
  {
    title: 'Show a frame',
    description:
      'Show one frame of a local video. With grid (the default), white lines mark every 10% of the width and height, to read box positions in percent. With boxes, the areas that will be erased are shaded red: each box is enlarged to 1.4 times its size (20% more on each side), as remove_text sends it. Use it to find the text, then to let the user confirm the boxes before remove_text.',
    inputSchema: {
      file: fileArg,
      at_seconds: z.number().min(0).describe('Where in the video, in seconds'),
      grid: z.boolean().optional().describe('Draw lines every 10% (default true)'),
      boxes: boxesArg.optional().describe('Boxes to preview, in percent of the frame'),
    },
    annotations: { readOnlyHint: true },
  },
  tool(async ({ file, at_seconds, grid, boxes }: { file: string; at_seconds: number; grid?: boolean; boxes?: Box[] }) => {
    const v = await readVideo(absolute(file))
    const regions = (boxes ?? []).map(toRegion)
    const jpeg = await frame(v, at_seconds * 1000, { grid: grid ?? true, regions })
    const lines = [`Frame at ${clock(Math.min(at_seconds * 1000, v.durationMs))} of ${clock(v.durationMs)} (${v.width}x${v.height}).${grid ?? true ? ' Grid lines every 10%.' : ''}`]
    if (regions.length)
      lines.push(
        `Red = what will be erased (each box enlarged to 1.4 times, clipped to the frame):`,
        ...regions.map((r, i) => `${i + 1}. ${regionText(r)}`),
        'The same areas apply to the whole part processed. Show this to the user and get their OK before remove_text.',
      )
    return { content: [{ type: 'text', text: lines.join('\n') }, image(jpeg)] }
  }),
)

const MODES = {
  select_area: 'Select area',
  subtitles: 'Subtitles',
  all_text: 'All text',
} as const

server.registerTool(
  'remove_text',
  {
    title: 'Remove text from a video',
    description:
      "Start removing text from a local video on the user's account. Uploads the video (or only the part between start_seconds and end_seconds), then the AI repaints every frame in the cloud: it takes 10 minutes or more (about 10 to 14 minutes per 30 seconds of video) and keeps running if this app closes. Costs 1 second of credit per second of the part, charged only if it succeeds. Only call after the user agreed to the mode, the part, the boxes (when used) and the cost. Returns a task id for get_task.",
    inputSchema: {
      file: fileArg,
      mode: z
        .enum(['select_area', 'subtitles', 'all_text'])
        .describe('select_area: erase everything inside the boxes (boxes required). subtitles: find subtitle and caption lines. all_text: also titles, labels and timestamps.'),
      boxes: boxesArg.optional().describe('In percent of the frame. Required for select_area; optional for the other modes, where they limit where text is looked for. Up to 6.'),
      start_seconds: z.number().min(0).optional().describe('Start of the part to process (default: the beginning)'),
      end_seconds: z.number().min(0).optional().describe('End of the part to process (default: the end)'),
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  },
  tool(async ({ file, mode, boxes, start_seconds, end_seconds }: { file: string; mode: keyof typeof MODES; boxes?: Box[]; start_seconds?: number; end_seconds?: number }, extra) => {
    const key = await requireKey()
    const v = await readVideo(absolute(file))
    checkLength(v)
    const regions = (boxes ?? []).map(toRegion)
    if (mode === 'select_area' && !regions.length) return fail('select_area needs at least one box over what to erase. Use video_frame with grid to find it, or choose subtitles or all_text, which find text on their own.')
    const start = Math.round((start_seconds ?? 0) * 1000)
    const end = Math.round(Math.min(end_seconds ?? v.durationMs / 1000, v.durationMs / 1000) * 1000)
    if (start >= v.durationMs) return fail(`start_seconds is past the end of the video (${clock(v.durationMs)}).`)
    if (end - start < MIN_CLIP_MS) return fail('The part to process must be at least 1 second long.')
    const cost = costOf(start, end)
    const account = await getAccount(key)
    if (account.seconds < cost) return fail(`This part needs ${plural(cost, 'second')} of credit and the account has ${account.seconds}. Choose a shorter part, or buy more seconds at ${links.pricing} and try again.`)

    const report = progress(extra)
    report(0, 100, 'Uploading')
    let fileId = await uploadVideo(key, v, (f) => report(Math.round(f * 80), 100, `Uploading ${Math.round(f * 100)}%`))
    report(82, 100, 'Checking the video')
    const ready = await waitReady(key, fileId)
    const hubDuration = ready.duration_ms ?? v.durationMs
    // The hub refuses a "clip" that is the whole video; judge that against its own measurement.
    const whole = start <= 0 && Math.min(end, hubDuration) >= hubDuration - 250
    if (!whole) {
      report(88, 100, 'Cutting the part')
      const clip = await createClip(key, fileId, start, Math.min(end, hubDuration), randomUUID())
      fileId = (await waitReady(key, clip.id)).id
    }
    report(95, 100, 'Starting')
    const input = mode === 'select_area' ? { file_id: fileId, erase_mode: 'manual', regions } : { file_id: fileId, erase_mode: 'auto', erase_type: mode === 'subtitles' ? 'subtitle' : 'text', ...(regions.length ? { regions } : {}) }
    const job = await createJob(key, ERASE_JOB, input, randomUUID())
    await rememberTask(job.id, { source: v.path, startMs: start, endMs: end, mode, whole, createdAt: new Date().toISOString() })
    report(100, 100, 'Started')
    const part = whole ? 'the whole video' : `${clock(start)} to ${clock(end)}`
    return text(
      [
        `Started task ${job.id}: ${MODES[mode]} on ${v.name}, ${part}${regions.length ? `, ${plural(regions.length, 'box', 'boxes')}` : ''}.`,
        `${plural(job.cost?.held ?? cost, 'second')} of credit are held and charged only if it succeeds.`,
        `It takes 10 minutes or more (about 10 to 14 minutes per 30 seconds of video) and keeps running if this app closes. Call get_task with this id in about 10 minutes; the result is saved next to the original as "${(await resultPath(undefined, v.path, job.id, whole ? undefined : { startMs: start, endMs: end })).stem}.mp4"${whole ? '' : ' and holds only that part'}. It also appears in Recent tasks at ${links.tasks}.`,
      ].join('\n'),
    )
  }),
)

const elapsed = (job: Job) => clock(Date.now() - Date.parse(job.created_at)).replace(/\.\d$/, '')

server.registerTool(
  'get_task',
  {
    title: 'Check a text removal task',
    description: 'Check a text removal task started with remove_text. When it has finished, saves the result MP4 on this computer (next to the original unless save_to is given) and returns the path. While it runs, says how long it has been running.',
    inputSchema: {
      task_id: z.string().describe('The id remove_text returned'),
      save_to: z.string().optional().describe('A folder or .mp4 path to save the result to (default: next to the original video)'),
    },
    annotations: { openWorldHint: true },
  },
  tool(async ({ task_id, save_to }: { task_id: string; save_to?: string }) => {
    const key = await requireKey()
    const job = await getJob(key, task_id.trim())
    if (job.type !== ERASE_JOB) return fail('That id is not a text removal task.')
    if (!TERMINAL.includes(job.status)) return text(`${job.status === 'queued' ? 'Waiting to start' : 'Still removing text'}: ${elapsed(job)} since it started. It takes 10 minutes or more; check again in a few minutes.`)
    if (job.status !== 'succeeded') return fail(jobErrorMessage(job.status === 'canceled' ? { code: 'canceled' } : job.error))
    const out = job.outputs?.[0]
    if (!out) return fail(`The result is no longer available: results are deleted after ${RESULT_RETENTION_DAYS} days.`)
    const record = await taskRecord(job.id)
    if (record?.savedTo && !save_to) return text(`Done. The result was already saved to ${record.savedTo}.`)
    const { folder, stem } = await resultPath(save_to ? absolute(save_to) : undefined, record?.source, job.id, record?.whole === false ? record : undefined)
    const saved = await download(out.url, folder, stem, '.mp4')
    await markSaved(job.id, saved.path)
    return text(`Done. Saved the video without the text to ${saved.path} (${mb(saved.bytes)}).${job.cost?.charged != null ? ` Used ${plural(job.cost.charged, 'second')} of credit.` : ''}`)
  }),
)

server.registerTool(
  'list_tasks',
  {
    title: 'Recent text removal tasks',
    description: "List the account's recent text removal tasks with their status, newest first.",
    inputSchema: { limit: z.number().int().min(1).max(50).optional().describe('How many (default 10)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  tool(async ({ limit }: { limit?: number }) => {
    const key = await requireKey()
    const jobs = (await listJobs(key, Math.min(100, (limit ?? 10) * 3))).items.filter((j) => j.type === ERASE_JOB).slice(0, limit ?? 10)
    if (!jobs.length) return text('No text removal tasks on this account yet.')
    const lines = await Promise.all(
      jobs.map(async (j) => {
        const r = await taskRecord(j.id)
        const when = new Date(j.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
        const seconds = j.cost?.charged ?? j.cost?.held
        return `${j.id} · ${j.status} · ${when}${seconds != null ? ` · ${plural(seconds, 'second')}` : ''}${r ? ` · ${r.source}` : ''}${r?.savedTo ? ` · saved to ${r.savedTo}` : ''}`
      }),
    )
    return text(lines.join('\n'))
  }),
)

server.registerTool(
  'cancel_task',
  {
    title: 'Cancel a task',
    description: 'Cancel a text removal task that is still waiting to start; its held seconds are returned. A task that has started cannot be canceled (it is only charged if it succeeds).',
    inputSchema: { task_id: z.string() },
    annotations: { destructiveHint: true, openWorldHint: true },
  },
  tool(async ({ task_id }: { task_id: string }) => {
    const j = await cancelJob(await requireKey(), task_id.trim())
    return text(j.status === 'canceled' ? 'Canceled; nothing was charged.' : `The task is ${j.status} and was not canceled.`)
  }),
)

// ---------- downloading ----------

const safe = (s: string) => s.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'post'

async function savePost(post: Post, platform: string, folder: string): Promise<string[]> {
  const base = `${platform}-${safe(post.id ?? post.author?.username ?? String(Date.now()))}`
  const items = post.medias.filter((m) => m.media_type !== 'live')
  const saved: string[] = []
  let n = 0
  for (const m of items) {
    const suffix = items.length > 1 ? `-${++n}` : ''
    const url = m.media_type === 'video' ? bestVideo(m)?.url : m.resource_url
    if (!url) continue
    const kind: Record<Media['media_type'], [string, string]> = { video: ['', '.mp4'], image: ['', '.jpg'], audio: ['-audio', '.m4a'], file: ['', '.bin'], live: ['', '.mp4'] }
    const [tag, ext] = kind[m.media_type]
    try {
      const f = await download(url, folder, `${base}${suffix}${tag}`, ext)
      saved.push(`${f.path} (${mb(f.bytes)})`)
    } catch (e) {
      saved.push(`not saved: ${m.media_type}${suffix} (${(e as Error).message})`)
    }
  }
  return saved
}

server.registerTool(
  'download_video',
  {
    title: 'Download a TikTok, Instagram, Pinterest or X video',
    description: `Save the video (without the platform's watermark where it adds one), images and sound of a public post to this computer, or the latest posts of a public profile (TikTok, Instagram and X; a profile counts as ${DOWNLOAD_COST.profile} downloads). Takes ${SUPPORTED}. Uses one of the ${DAILY_DOWNLOADS} free downloads a day when there are any left; otherwise it uses ${PAID_DOWNLOAD_CREDITS} second of credit, and only when use_credit is true, after the user agreed. Only for the user's own videos or ones they may use.`,
    inputSchema: {
      url: z.string().describe('The link to the post, pin or profile'),
      use_credit: z.boolean().optional().describe(`Use ${PAID_DOWNLOAD_CREDITS} second of credit when no free downloads are left (default false)`),
      folder: z.string().optional().describe('Folder to save into (default: Downloads/VideoTextRemover)'),
    },
    annotations: { openWorldHint: true },
  },
  tool(async ({ url, use_credit, folder }: { url: string; use_credit?: boolean; folder?: string }) => {
    const target = classify(url)
    if (!target) return fail(`That link is not supported. Use ${SUPPORTED}.`)
    const key = await requireKey()
    const account = await getAccount(key)
    let paid = account.downloads < DOWNLOAD_COST[target.kind]
    if (paid && !use_credit)
      return fail(
        `No free downloads left today (${account.downloads} left; this ${target.kind} needs ${DOWNLOAD_COST[target.kind]}). Free downloads (${DAILY_DOWNLOADS} a day) are added on days the user signs in on videotextremover.ai. Otherwise this download uses ${PAID_DOWNLOAD_CREDITS} second of credit (the account has ${account.seconds}): ask the user, then call again with use_credit true.`,
      )
    if (paid && account.seconds < PAID_DOWNLOAD_CREDITS) return fail(`No free downloads left today and no seconds of credit. Buy seconds at ${links.pricing}, or sign in on videotextremover.ai tomorrow for new free downloads.`)

    let job: Job
    try {
      job = await createJob(key, paid ? `${target.job}.paid` : target.job, { url: target.url }, randomUUID())
    } catch (e) {
      // The free downloads ran out between reading the balance and starting.
      if (!(e instanceof HubError && e.code === 'credits.insufficient') || paid || !use_credit) throw e
      paid = true
      job = await createJob(key, `${target.job}.paid`, { url: target.url }, randomUUID())
    }
    const started = Date.now()
    while (!TERMINAL.includes(job.status) && Date.now() - started < 90_000) {
      await sleep(1200)
      job = await getJob(key, job.id)
    }
    if (job.status === 'failed') {
      if ((job.error?.message ?? '').startsWith('input.')) return fail(`That link is not supported. Use ${SUPPORTED}.`)
      return fail(`${target.name} did not return this ${target.kind}. Check that it is public and that the link opens in a browser, then try again. Failed attempts are not charged.`)
    }
    if (job.status !== 'succeeded') return fail('This is taking longer than usual. Try again in a minute; a failed attempt is not charged.')
    const result = job.output?.result
    const dir = folder ? absolute(folder) : defaultFolder()
    const charge = paid ? `Used ${PAID_DOWNLOAD_CREDITS} second of credit.` : `Used ${plural(DOWNLOAD_COST[target.kind], 'free download')}.`
    const notice = 'Only reuse videos that are the user’s own or that they have permission to use.'
    if (isProfile(result)) {
      const name = result.profile?.username ?? 'profile'
      const sub = resolve(dir, `${target.platform}-${safe(name)}`)
      const lines = [`${target.name} profile ${name}: ${plural(result.posts.length, 'post')}${result.has_more ? ' (the latest page)' : ''}, saved to ${sub}.`]
      for (const p of result.posts) {
        const caption = plainText(p.text)?.replace(/\s+/g, ' ').slice(0, 80)
        lines.push(`- ${p.post_url ?? p.id ?? 'post'}${caption ? `: ${caption}` : ''}`, ...(await savePost(p, target.platform, sub)).map((s) => `  ${s}`))
      }
      return text([...lines, charge, notice].join('\n'))
    }
    if (isPost(result)) {
      const saved = await savePost(result, target.platform, dir)
      const caption = plainText(result.text)?.replace(/\s+/g, ' ').slice(0, 200)
      const by = result.author?.username ? ` by @${result.author.username}` : ''
      return text([`${target.name} post${by}${caption ? `: "${caption}"` : ''}`, ...(saved.length ? saved.map((s) => `- ${s}`) : ['Nothing to save in this post.']), charge, notice].join('\n'))
    }
    return fail(`${target.name} returned nothing to download for this link.`)
  }),
)

await server.connect(new StdioServerTransport())
