import { createRequire } from 'node:module'

// Where VideoTextRemover lives and the names of its hub configuration. They
// mirror web/lib/hub/config.ts and web/lib/tool/flow.ts, so a request this
// server makes is the same one the website makes for the same account.

export const VERSION: string = createRequire(import.meta.url)('../package.json').version

export const HUB_URL = (process.env.VTR_HUB_URL || 'https://hub.apimodels.app').replace(/\/+$/, '')
export const SITE_URL = 'https://videotextremover.ai'

// Public key that identifies the VideoTextRemover web app to the hub (the prod app). It must be the
// website's own, or approving a sign-in code on the website fails with device.env_mismatch. Not a secret.
export const APP_KEY = 'pk_live_2cngQhnUer6A9ztKBp0zUrh1P7uZ8ndWX'

export const UPLOAD_PURPOSE = 'vtr_input'
export const ERASE_JOB = 'video.text_erase'
export const MEDIA_POST_JOB = 'media.extract'
export const MEDIA_PROFILE_JOB = 'media.playlist'
export const CREDIT_ASSET = 'credits'
export const DOWNLOAD_ASSET = 'downloads'

export const MAX_BYTES = 500 * 1024 * 1024
export const MAX_DURATION_MS = 10 * 60 * 1000
export const MIN_CLIP_MS = 1000
/** Boxes per video, as on the website (web/lib/site.ts maxBoxes). */
export const MAX_BOXES = 6
/** Every box gets this share of its width and height added on each side: 1.4 times as wide and tall (owner 2026-10-19). */
export const BOX_PAD = 0.2
export const MIN_BOX = 0.02

/** Downloads a request uses from the daily allowance: a post is 1, a profile page is 3 (web/lib/downloader.ts). */
export const DOWNLOAD_COST = { post: 1, profile: 3 } as const
export const DAILY_DOWNLOADS = 3
/** Seconds of credit a download uses once the free ones are gone. */
export const PAID_DOWNLOAD_CREDITS = 1
export const RESULT_RETENTION_DAYS = 7

/**
 * Credits for a part of a video: 1 per started second, at least 1. Mirrors the hub (jobs.DURATION_TOLERANCE_MS):
 * the first 100 ms past a whole second are not counted.
 */
export const costOf = (startMs: number, endMs: number) => Math.max(1, Math.ceil((endMs - startMs - 100) / 1000))

export const links = {
  pricing: `${SITE_URL}/pricing`,
  account: `${SITE_URL}/account`,
  tasks: `${SITE_URL}/tasks`,
  connect: (code: string) => `${SITE_URL}/connect?code=${encodeURIComponent(code)}`,
}
