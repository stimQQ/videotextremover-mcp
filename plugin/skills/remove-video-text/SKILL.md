---
name: remove-video-text
description: Remove burned-in subtitles, captions, titles, timestamps and other on-screen text from a video file with VideoTextRemover.ai, and download TikTok, Instagram, Pinterest or X videos. Use when the user wants text, subtitles or captions erased from an MP4 or MOV, a clean copy of their own TikTok or Reel without captions, or a social video saved to their computer. Uses the videotextremover MCP tools.
---

# Remove text from a video with VideoTextRemover.ai

VideoTextRemover.ai repaints the picture behind burned-in text with AI, instead of blurring or cropping it. It runs on the user's videotextremover.ai account through the `videotextremover` MCP tools: `connect`, `account`, `inspect_video`, `video_frame`, `remove_text`, `get_task`, `list_tasks`, `cancel_task`, `download_video`.

## Facts to keep straight

- Input: MP4 or MOV, up to 500 MB and 10 minutes. Output: MP4 at the same resolution, up to 1080p.
- Cost: 1 second of credit per second of the part processed, in every mode. Failed tasks are not charged. Credit packs start at 100 seconds; see videotextremover.ai/pricing.
- Time: 10 minutes or more. About 10 to 14 minutes for 30 seconds of video, longer for longer videos. It runs in the cloud and keeps going if the app closes.
- A started task cannot be canceled. Only a task still waiting to start can be.
- Results are kept for 7 days.
- Only process videos the user owns or may use. The Terms do not allow removing watermarks, logos or credits that identify a video's owner. Decline those requests.

## Workflow

1. **Check the video.** Call `inspect_video` with the full path. It returns the length, the cost of the whole video and 6 frames. Look at the frames to see what text there is and where.
2. **Sign in if needed.** If a tool says it is not connected, call `connect`. It opens the browser; the user signs in with Google and clicks Approve. If it returns "waiting", tell the user, and call `connect` again once they approve.
3. **Choose a mode with the user.** Recommend one from what you saw, in plain words, and let the user decide:
   - **select_area**: erases everything inside boxes, text or not. Best for text that stays in one place for the whole part, such as a subtitle band or a corner title. The most predictable.
   - **subtitles**: finds subtitle and caption lines on its own in every frame. Best for film subtitles and social captions that move from line to line. Titles, labels or timestamps may be left in.
   - **all_text**: finds every word: captions plus titles, labels, timestamps and lower thirds. Text to keep, such as a brand name on a product, can go too; limit it with boxes.
   - In subtitles and all_text, optional boxes limit where text is looked for.
4. **Boxes (select_area, or to limit the other modes).**
   - Call `video_frame` with `grid` at a moment the text is visible. Lines mark every 10% of the width and height.
   - Read each box off the grid in percent: `left`, `top`, `width`, `height`. Cover the text with a little margin, and keep boxes as small as the text allows; large boxes give weaker results. Use up to 6 boxes.
   - A box covers the same spot for the whole part. If the text moves, check frames at other times (from `inspect_video`, or more `video_frame` calls) and make sure every position is covered. Text that moves a lot suits subtitles mode better.
   - Call `video_frame` again with the boxes. The red areas are exactly what will be erased: each box is enlarged 1.4 times by the tool, so do not add that margin yourself. Show this preview to the user and ask them to confirm or adjust.
5. **Confirm before spending.** Say the mode, the part (`start_seconds` and `end_seconds` for less than the whole video), the number of boxes, the cost in seconds against the balance, and that it takes 10 minutes or more. Wait for a clear yes.
6. **Start.** Call `remove_text`. Give the user the task id and say when to check back.
7. **Collect the result.** Call `get_task` after about 10 minutes, then every few minutes. When it is done it saves `<name>-no-text.mp4` next to the original (or to `save_to`) and returns the path.

## What works well

- Works best: small text on clean backgrounds and text that stays in place, as in talking-head videos, product ads, review clips and film subtitles.
- Weaker results: large text that fills much of the frame, busy fast-moving backgrounds, text that moves across the frame, heavily compressed or very low-resolution video. Faint traces can remain. Say so before the user spends credit on such a video, and suggest trying a short part first.
- Soft subtitles (a separate track the player can switch off) are not burned in. Turn them off in the player or remove the track with ffmpeg instead; no credit needed.

## Downloading videos

`download_video` saves the video (without the platform watermark where the platform adds one), images and sound of a public TikTok, Instagram, Pinterest or X post, or the latest posts of a public TikTok, Instagram or X profile. Files go to Downloads/VideoTextRemover unless `folder` is given.

- Each account gets 3 free downloads a day on days the user signs in on videotextremover.ai; a profile counts as 3. Without free downloads, each download uses 1 second of credit. Only pass `use_credit: true` after the user agrees.
- Not supported: Stories, private accounts, whole Pinterest boards, other sites.
- Only for the user's own videos or ones they have permission to use. Downloading does not give the right to repost.
- A common chain: download the user's own TikTok or Reel, then remove its captions with the steps above.

## When something fails

- "Not connected" or "connection has ended": call `connect`.
- Not enough seconds: tell the user the cost and balance, and suggest a shorter part or buying seconds at videotextremover.ai/pricing.
- "already have videos processing": 2 tasks can run at a time; wait for one to finish.
- A failed task is not charged. Suggest another mode, or tighter or looser boxes, before trying again.
