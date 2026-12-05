# VideoTextRemover.ai MCP server

Remove burned-in subtitles, captions, titles and other on-screen text from your videos with AI, and download TikTok, Instagram, Pinterest and X videos, from Claude, Cursor and other AI apps that support MCP.

It works on your [videotextremover.ai](https://videotextremover.ai) account: the AI repaints the picture behind the text instead of blurring or cropping it, and returns the video at the same resolution, up to 1080p.

Ask your AI app things like:

- "Remove the subtitles from ~/Movies/interview.mp4"
- "Erase the caption bar at the bottom of clip.mov, only from 0:05 to 0:20"
- "Download my TikTok https://www.tiktok.com/@me/video/… and remove its captions"

## Install

You need Node.js 18.17 or later. ffmpeg comes with the package.

**Claude Code**

```bash
claude mcp add videotextremover -- npx -y videotextremover-mcp
```

**Claude Desktop**: Settings, Developer, Edit Config, then add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "videotextremover": {
      "command": "npx",
      "args": ["-y", "videotextremover-mcp"]
    }
  }
}
```

**Cursor** (`~/.cursor/mcp.json`), **Windsurf** (`~/.codeium/windsurf/mcp_config.json`) and other MCP apps: the same `mcpServers` entry.

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "videotextremover": {
      "command": "npx",
      "args": ["-y", "videotextremover-mcp"]
    }
  }
}
```

## Sign in

The first time you ask for something that needs your account, the app calls `connect`. Your browser opens videotextremover.ai with a one-time code: sign in with Google (an account is created if you have none) and click Approve. The app picks up the connection on its own.

To sign an app out, use Connected AI apps on your [account page](https://videotextremover.ai/account), or the `disconnect` tool.

## Tools

| Tool | What it does |
|---|---|
| `connect` | Sign in through your browser |
| `account` | Seconds of credit and free downloads left |
| `inspect_video` | Length, cost and 6 frames of a local video (nothing uploaded) |
| `video_frame` | One frame with a 10% grid, or with the boxes that will be erased shaded red |
| `remove_text` | Start removing text: Select area (boxes), Subtitles or All text, for the whole video or a part |
| `get_task` | Check a task and save the finished video next to the original |
| `list_tasks` | Recent tasks |
| `cancel_task` | Cancel a task that has not started yet |
| `download_video` | Save a TikTok, Instagram, Pinterest or X post (or a public profile's latest posts) |

### The three modes

- **Select area** erases everything inside the boxes, text or not. Best for text that stays in one place, such as a subtitle band.
- **Subtitles** finds subtitle and caption lines on its own, even when they move.
- **All text** also finds titles, labels and timestamps.

Before any credit is spent, the app shows you the boxes on a frame (enlarged 1.4 times, as they are sent) and the cost.

## Prices and limits

- 1 second of video costs 1 credit, in every mode. Failed tasks are not charged. [Plans and credit packs](https://videotextremover.ai/pricing) start at 100 seconds.
- New accounts get 30 free seconds a month in supported countries.
- MP4 or MOV, up to 500 MB and 10 minutes. Processing takes 10 minutes or more (about 10 to 14 minutes per 30 seconds) and runs in the cloud.
- Downloads: 3 free a day on days you sign in on videotextremover.ai, then 1 second of credit each.

## Privacy

- Frames and box previews are made on your computer. Only the video (or the part you choose) is uploaded, and uploads and results are deleted after 7 days.
- Downloaded files come straight from the platform's servers to your computer.
- The key is saved in `~/.config/videotextremover/credentials.json` (`%APPDATA%\videotextremover` on Windows), readable only by you.

Only process videos you own or have permission to use. The [Terms](https://videotextremover.ai/terms) do not allow removing watermarks, logos or credits that identify a video's owner.

## Settings

| Variable | Use |
|---|---|
| `VIDEOTEXTREMOVER_API_KEY` | Use this key instead of signing in |
| `VTR_DOWNLOAD_DIR` | Where downloads and results without a source folder go (default `~/Downloads/VideoTextRemover`) |
| `FFMPEG_PATH` | Use your own ffmpeg |
| `VTR_NO_BROWSER` | Do not open the browser on `connect`; open the printed link yourself |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | Send requests through a proxy |

## Help

support@videotextremover.ai

VideoTextRemover.ai is operated by PIXLUME LLC, a company registered in the United States. Not affiliated with videotextremover.com.
