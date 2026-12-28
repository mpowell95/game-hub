---
name: dropbox
description: Review the screenshots / screen recordings Matt JUST uploaded to Dropbox. Use when Matt types /dropbox (with or without comments after it), or says "look at what I just uploaded to Dropbox", "watch the new recording", "check the screenshots in Dropbox".
argument-hint: "[what to look for, or what to change]"
---

# /dropbox: review the newest Dropbox upload

Matt's comments (may be empty): **$ARGUMENTS**

"Newest" means uploaded **seconds or minutes ago**. Matt films a game on his iPhone, uploads, then
types `/dropbox`. Never review an old file thinking it is the new one.

## 1. Find the newest upload

Load the Dropbox tools with ToolSearch (`select:mcp__Dropbox__list_folder,mcp__Dropbox__download_link`).

1. `list_folder` path `/Claude Code Refs`, `recursive: false`. Also `list_folder` path `""`,
   `recursive: false` (in case he dropped it at the root). Page until `has_more` is false.
   **Skip the `Old` folder** (archived refs; its files show a fake recent `modified_time` from the move).
2. Sort files by **`modified_time`** (upload time), newest first. Not by name, not `client_modified`.
3. **The batch** = the newest file, plus each next-older file uploaded within 5 minutes of the one
   after it. Matt often uploads 5-20 photos at once; review them all, oldest to newest.
4. If his comments name something else ("the last 3", "just the video", "yesterday's recording"),
   do that instead.
5. **Freshness check:** if the newest file is more than ~20 minutes older than now (`date -u`),
   say so in one line ("Newest is `X`, uploaded 3 h ago. Still uploading?") and stop. Do not review
   stale files.
6. If nothing is in those folders, `list_folder` path `""` recursive (skip `/Claude Code Refs/Old/`).

Tell Matt in one line what you are reviewing (names, count, length of any video).

## 2. Download and turn into images

Work in your scratchpad directory, one new folder per run (`<scratchpad>/dropbox/<time>/`).

- `download_link` with the `id:` of each file (`expiration_in_sec: 900`). The URL is **single-use**:
  fetch it exactly once with `curl -sS -L -o <file> '<url>'`; never HEAD or preview it.
- Run `bash .claude/skills/dropbox/prep.sh <file> <out-dir>` on each file. It prints `READ <path>`
  for every image to open:
  - **Video**: contact sheets, 12 frames each, a timestamp on every frame, ~36 frames total.
  - **HEIC** (iPhone photos): converted to JPG (installs `pillow-heif` on first use).
  - **PNG/JPG**: resized to fit one Read.
- **Read every image it prints.** Do not skim one sheet and guess the rest.
- Need detail at a moment (small text)? Pull a full-size frame with the `TIP` command it prints.

### Videos: have Gemini watch it too

The sheets are about 36 frames, so they miss fast moments, and they have no sound. Gemini gets the whole video.

1. **Look at the sheets first.** Send the video only if every sheet shows a Game Hub game. The key is free: Google may use the
   video, and people may review it. Never send one that shows the Admin page, player codes, Messages, match chat, a phone
   notification, another app, or anything from B2i or Cerity. Then say in one line that Gemini was skipped, and why.
2. Ask it (Bash timeout 600000):
   `bash .claude/skills/watch/run.sh <file> "<question>"`
   Question: name the game, give Matt's comments word for word, and ask for every event, anything that looks wrong, and
   everything said aloud, each with its time.
3. **Check each claim that matters yourself.** For each time it gives, start about 0.5 s early:
   `bash .claude/skills/dropbox/prep.sh burst <file> <out-dir> <start-sec> 1.5`
   This is every frame of that moment. Read them all. Never change a game on Gemini's word alone.
4. If it fails (no key, free limit used up), say so in one line. Then burst the moments that look busy on the sheets.

## 3. Review

- **Which game and screen** is it? (Top bar, title, layout. Check the game's `CLAUDE.md`.)
- **If Matt wrote comments**, they are the brief: answer exactly what he asked, point at the
  timestamps / photos that show it. If he asked for a change, make it; per the root `CLAUDE.md` a
  change means live on the deployed Game Hub (commit, PR, merge, check the Pages deploy).
- **If he wrote nothing**, report what you see happen, then every problem you spot: bugs, glitches,
  stuck states, layout overlap or clipping, text cut off, wrong scores, things that contradict
  the root `CLAUDE.md` (too many words, "You" instead of profile names, hue-only markers). Then ask
  which to fix. Do not change code unprompted.
- Cite evidence: "at 0:08 the disc goes off the pitch", "IMG_5642: score reads 1-1 but...".
- Be honest about limits: Gemini and the sheets both sample, so a fast moment can be missed. Say what you saw in the
  frames, what only Gemini reported, and "I can't tell" rather than guess.

## Rules

- **Read-only on Dropbox.** Never move, rename, delete, share or create anything there.
- Never put a download URL in a reply, commit or file (anyone with it can fetch the file).
- Delete the downloaded media when done (videos can be 150 MB; disk is limited). Keep the JPGs
  only while you still need them.
- Report on the game in the recording only (root `CLAUDE.md`, "Answer about the game you were
  asked about").
