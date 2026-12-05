import { MEDIA_POST_JOB, MEDIA_PROFILE_JOB } from './config.js'

// Which links the downloaders accept, and the shape of what the hub returns
// for them (apimodels media-downloader, passed through unchanged). Copied from
// web/lib/downloader.ts, whose patterns match the hub job types' input_patterns
// (scripts/videotextremover_setup.py in backend-hub): keep the three in step.

export type Platform = 'tiktok' | 'x' | 'pinterest' | 'instagram'
export type LinkKind = 'post' | 'profile'

interface Rules {
  name: string
  post: RegExp
  profile: RegExp
  reserved?: string[]
  normalize?: (url: string) => string
}

const PLATFORMS: Record<Platform, Rules> = {
  tiktok: {
    name: 'TikTok',
    post: /^https:\/\/(www\.|m\.)?tiktok\.com\/@[\w.-]+\/(video|photo)\/\d+\S*$|^https:\/\/(vm|vt)\.tiktok\.com\/\w+\/?\S*$/,
    profile: /^https:\/\/(www\.|m\.)?tiktok\.com\/@[\w.-]+\/?(\?\S*)?$/,
  },
  x: {
    name: 'X',
    post: /^https:\/\/(www\.|mobile\.)?(x|twitter)\.com\/(\w{1,15}|i(\/web)?)\/status\/\d+\S*$/,
    profile: /^https:\/\/(www\.|mobile\.)?(x|twitter)\.com\/(\w{1,15})\/?(\?\S*)?$/,
    reserved: ['home', 'explore', 'search', 'notifications', 'messages', 'settings', 'compose', 'login', 'signup', 'logout', 'tos', 'privacy', 'hashtag', 'intent', 'share', 'i'],
  },
  pinterest: {
    name: 'Pinterest',
    post: /^https:\/\/([a-z]{2}\.|www\.)?pinterest\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})\/pin\/\d+\/$|^https:\/\/pin\.it\/\w+$/,
    // Boards and profiles cannot be listed by the upstream.
    profile: /(?!)/,
    normalize: (url) => {
      const pin = /^(https:\/\/(?:[a-z]{2}\.|www\.)?pinterest\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2}))\/pin\/(?:[\w-]*--)?(\d+)/i.exec(url)
      if (pin) return `${pin[1].toLowerCase()}/pin/${pin[2]}/`
      const short = /^https:\/\/pin\.it\/(\w+)/i.exec(url)
      return short ? `https://pin.it/${short[1]}` : url
    },
  },
  instagram: {
    name: 'Instagram',
    post: /^https:\/\/www\.instagram\.com\/(p|reel|reels|tv)\/[\w-]+\/$|^https:\/\/www\.instagram\.com\/share\/((p|reel|reels)\/)?[\w-]+\/$/,
    profile: /^https:\/\/www\.instagram\.com\/([\w.]{1,30})\/$/,
    reserved: ['explore', 'accounts', 'direct', 'stories', 'reels', 'reel', 'p', 'tv', 'share', 'about', 'legal', 'developer', 'web', 'challenge', 'emails', 'directory', 'privacy', 'terms', 'api', 'oauth', 'session', 'login', 'signup', 'lite', 'press', 'blog'],
    normalize: (url) => {
      const share = /^https:\/\/(?:www\.)?instagram\.com\/share\/(?:(p|reels?)\/)?([\w-]+)/i.exec(url)
      if (share) return `https://www.instagram.com/share/${share[1] ? `${share[1].toLowerCase()}/` : ''}${share[2]}/`
      const post = /^https:\/\/(?:www\.|m\.)?instagram\.com\/(?:[\w.]{1,30}\/)?(p|reels?|tv)\/([\w-]+)/i.exec(url)
      if (post) return `https://www.instagram.com/${post[1].toLowerCase()}/${post[2]}/`
      const user = /^https:\/\/(?:www\.|m\.)?instagram\.com\/([\w.]{1,30})\/?(?:[?#]\S*)?$/i.exec(url)
      return user ? `https://www.instagram.com/${user[1]}/` : url
    },
  },
}

export const SUPPORTED =
  'a public TikTok video or profile, X (Twitter) post or profile, Pinterest pin (one at a time) or Instagram Reel, post or profile link. Stories, private accounts and other sites are not supported'

const platformOf = (url: string): Platform | null => {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
  if (/(^|\.)tiktok\.com$/.test(host)) return 'tiktok'
  if (/(^|\.)(x|twitter)\.com$/.test(host)) return 'x'
  if (/(^|\.)instagram\.com$/.test(host)) return 'instagram'
  if (/(^|\.)pinterest\.[a-z.]+$/.test(host) || host === 'pin.it') return 'pinterest'
  return null
}

/** Cleans a pasted link (spaces, missing scheme, http) and says what it is, or null if no downloader takes it. */
export function classify(raw: string): { platform: Platform; name: string; kind: LinkKind; url: string; job: string } | null {
  let url = raw.trim()
  if (!url) return null
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  url = url.replace(/^http:\/\//i, 'https://')
  const platform = platformOf(url)
  if (!platform) return null
  const rules = PLATFORMS[platform]
  if (rules.normalize) url = rules.normalize(url)
  if (rules.post.test(url)) return { platform, name: rules.name, kind: 'post', url, job: MEDIA_POST_JOB }
  if (rules.profile.test(url) && !rules.reserved?.includes(new URL(url).pathname.split('/')[1].toLowerCase())) return { platform, name: rules.name, kind: 'profile', url, job: MEDIA_PROFILE_JOB }
  return null
}

export interface Variant {
  quality?: number
  quality_label?: string
  video_url?: string
  audio_url?: string
}

export interface Media {
  media_type: 'video' | 'image' | 'audio' | 'live' | 'file'
  resource_url?: string
  preview_url?: string
  duration?: number
  variants?: Variant[]
}

export interface Post {
  id?: string
  text?: string
  post_url?: string
  author?: { username?: string; display_name?: string }
  medias: Media[]
}

export interface Profile {
  profile?: { username?: string; display_name?: string }
  posts: Post[]
  has_more?: boolean
}

export const isProfile = (r: unknown): r is Profile => typeof r === 'object' && r !== null && Array.isArray((r as Profile).posts)
export const isPost = (r: unknown): r is Post => typeof r === 'object' && r !== null && Array.isArray((r as Post).medias)

/**
 * The best file for a video. X lists every quality as a complete MP4; a variant whose sound is a separate track
 * would need merging, so it is left out. Without usable variants (TikTok, Instagram) there is one file.
 */
export function bestVideo(m: Media): { label: string | null; url: string } | null {
  const v = (m.variants ?? []).filter((x) => x.video_url && !x.audio_url).sort((a, b) => (b.quality ?? 0) - (a.quality ?? 0))[0]
  if (v) return { label: v.quality_label ?? (v.quality ? `${v.quality}p` : null), url: v.video_url! }
  return m.resource_url ? { label: null, url: m.resource_url } : null
}

/** Post text arrives HTML-escaped from some sites (X sends &amp;). */
export const plainText = (s?: string) => s?.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
