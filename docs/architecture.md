# Architecture

One Node process, one SQLite file, one job at a time. Everything runs on the owner's machine except the API calls.

```
RESEARCH → SCRIPT → AWAITING_SCRIPT_APPROVAL (owner) → VOICE → ASSETS → EDIT → [SHORTS] → READY
```

| File (`backend/src`) | Job |
|---|---|
| `workflow/runner.ts` | Moves one episode forward one stage at a time; pausing, errors, restart recovery |
| `workflow/writing.ts` | Research and script prompts (Gemini) |
| `workflow/voice.ts` | Narration, and `take-1.json`: model, voice, settings and per-character timing |
| `workflow/speechText.ts` | Applies the owner's pronunciation notes by meaning; only noted words may change |
| `workflow/assets.ts` | One licensed clip or photo per scene, downloaded to disk; swaps on request |
| `workflow/clipReview.ts` | Gemini looks at candidate stills and scores them; plans pictures for edited lines |
| `workflow/captions.ts` | Caption lines as ASS (burned in) and SRT |
| `workflow/render.ts` | FFmpeg assembly, output check, shorts |
| `workflow/publish.ts`, `workflow/thumbnail.ts` | Titles, description, tags, and thumbnails drawn over stills from the video |
| `providers/*` | One file per external API |

## Rules worth keeping

- **Voice is paid once per script.** The take is reused until the owner presses regenerate, even if voice settings or pronunciation notes changed since.
- **`ASSETS` is safe to repeat.** It skips scenes whose clip is already on disk, so resume always re-enters there.
- **Provider failures are not "no results".** A bad key or rate limit is logged and that provider is skipped for the rest of the run.
- **Stock searches are one or two English words** (`util/visualQuery.ts`), an owner decision.
- **Scene timing** comes from character offsets in the *spoken* text. Captions show the *original* spelling.
- **Swapping a clip never renders.** `checkpoints` stage `EDIT` holds the clips in the finished video; the page offers a rebuild when they differ.
- **Clip review never blocks.** If nothing scores well the closest clip is used and marked; a scene stops the episode only when no source returned anything.
- **Wikimedia:** public domain, CC0 and CC BY only.
- **Never color part of an Arabic line** in ASS text: a tag inside the line makes libass reverse the word order. Color whole lines.
- **Output is checked** (size, length, audio present) before an episode is marked ready.
- FFmpeg runs inside the episode's `render/` folder with relative names: its filter syntax breaks on Windows paths.
- The voice's saved settings are read from ElevenLabs and sent with every take. Leaving them out made `eleven_v4` drop Similarity, unlike the website.

The InVideo version is at the git tag `before-cleanup`. Old databases keep its columns; nothing reads them.
