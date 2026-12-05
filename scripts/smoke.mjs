// Calls the built server (dist/index.js) the way an AI app does, over stdio, and prints each tool's answer.
// Images are written next to the video as smoke-<tool>.jpg. Nothing is uploaded or charged unless you pass
// a tool that does (remove_text, download_video) and are connected.
//
//   node scripts/smoke.mjs <video.mp4> [tool [json-args]]
//
// Without a tool it runs the local ones (inspect_video, video_frame with and without boxes) and the account
// checks. VTR_CONFIG_DIR picks where the key is kept, VTR_NO_BROWSER=1 stops connect from opening a browser.

import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const [video, only, json] = process.argv.slice(2)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const client = new Client({ name: 'smoke-test', version: '0.0.0' })
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/index.js')], env: { ...process.env }, stderr: 'inherit' }))

const show = async (name, args) => {
  const started = Date.now()
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 20 * 60_000 })
  console.log(`\n=== ${name} ${JSON.stringify(args)} (${Date.now() - started} ms)${r.isError ? ' ERROR' : ''}`)
  for (const c of r.content) {
    if (c.type === 'text') console.log(c.text)
    if (c.type === 'image') {
      const out = join(dirname(video ?? root), `smoke-${name}-${Date.now()}.jpg`)
      writeFileSync(out, Buffer.from(c.data, 'base64'))
      console.log(`[image ${c.mimeType}, ${Math.round((c.data.length * 3) / 4 / 1024)} KB] -> ${out}`)
    }
  }
}

if (only) await show(only, json ? JSON.parse(json) : {})
else {
  const tools = (await client.listTools()).tools
  console.log(`${tools.length} tools: ${tools.map((t) => t.name).join(', ')}`)
  await show('inspect_video', { file: video })
  await show('video_frame', { file: video, at_seconds: 5 })
  await show('video_frame', { file: video, at_seconds: 5, boxes: [{ left: 15, top: 75, width: 70, height: 8 }] })
  await show('account', {})
  await show('remove_text', { file: video, mode: 'subtitles' })
  await show('download_video', { url: 'https://example.com/video' })
}
await client.close()
