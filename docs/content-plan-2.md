# Content plan 2 — 100 articles

Compiled 2026-12-31. This is the second wave. Wave one is `docs/content-plan.md`
and its 111 articles are already written and sitting in `src/content/blog/`.

**Read this whole file, then read §D and §G of `docs/content-plan.md`, before you
write a word.** §D is still the only place a *number* may come from. §G is still
the only place a claim about *our own tools* may come from — except where §0.3
below supersedes it, which it does in three places.

---

## 0. The rules, restated because they are the whole job

### 0.1 You are writing against 111 existing articles

The single way this wave fails is by competing with wave one. Before you write a
row, run:

```
ls src/content/blog/ | grep <keyword>
```

If something close already exists, read it. Your row must be answerable without
answering its primary query. If you cannot find an angle that survives that test,
**drop the row and report it**. A 90-article wave that ranks beats a 100-article
wave that splits its own traffic. This is rule B.3.3 from wave one and it still
holds.

### 0.2 The frontmatter schema will fail your build

Enforced by `src/lib/content.ts`:

| Field | Rule |
| --- | --- |
| `title` | ≤ 60 characters. The layout appends ` \| EPV`. |
| `slug` | lower-case, single hyphens, **file must be `<slug>.mdx`** |
| `description` | **50–200 chars enforced; aim for 120–158**, which is the band `seo-check.ts` passes |
| `date` | ISO. Use the window assigned to your cluster in §2. |
| `author` | `epv-team` |
| `category` | `Photo guides` \| `Video guides` \| `File formats` \| `Privacy` |
| `tags` | lower-case array. **Reuse existing tags** — a tag with <3 posts is noindexed |
| `cover` | `path`, `alt`, `width`, `height` — all four, width 1200 height 630 |
| `draft` | **`true`.** Every article in this wave. No exceptions. |
| `featured` | `false`. There is already a featured post. |
| `faq` | optional `[{q, a}]` |
| `howTo` | optional `{name, steps:[{name, text}]}` |
| `relatedTools` | paths from `TOOLS` in `src/lib/site.ts` |

Quote any frontmatter string containing a colon. YAML reads `a: some text: more`
as a nested mapping and fails before validation can say anything useful.

### 0.3 What the tools actually do — verified in source 2026-12-31

These were read out of the code today. They **supersede** `docs/content-plan.md`
§G where they conflict.

**The six video tools now exist as their own pages** and are in `TOOLS` in
`src/lib/site.ts` as of this commit: `/video/gif/`, `/video/compress/`,
`/video/trim/`, `/video/convert/`, `/video/audio/`, `/video/vertical/`. You may
name them in `relatedTools`. Send a reader to the single-task page, not to
`/video/edit/`, whenever the job is one thing.

**There is no MP3 encoder.** `src/components/videotools/ExtractAudio.tsx` offers
**M4A (AAC) or WAV**, and a mute option. The file's own copy explains why: no
browser ships an MP3 encoder and this site takes no dependencies. You may NOT
write "convert video to MP3" as a promise. You MAY write the honest article —
that M4A is what you get, that it holds AAC, that anything which asked for an
MP3 will accept an M4A. Row 32 is exactly that article.

**Caveat, verified 2026-12-31 and missing from the first draft of this section:**
`exportAudioOnly` in `src/video/export-extras.ts` is not unconditionally M4A.
`const codec = caps.encodeAudio.includes("aac") ? "aac" : "opus"` — where the
browser has no AAC encoder it falls back to **Opus in a WebM**, and the download
is named `.webm`. Say "M4A, or Opus in a WebM where the browser has no AAC
encoder" rather than promising M4A flatly. Two further limits found in the same
pass: the audio tool has **no range selector** (extracting part of the audio is
a two-pass job through `/video/trim/` first), and output is **always stereo** —
there is no mono option, which for speech doubles the file for nothing.

**Video conversion outputs MP4 or WebM only.** `ConvertVideo.tsx`, `to: "mp4" |
"webm"`. No MKV, AVI or MOV *output*. Those are accepted as *input* in the
picker (`VIDEO_ACCEPT` lists `.mkv`, `.avi`, `.ogv`, `.3gp`, `.ts`, `.mts`,
`.m2ts` among others) but `useVideoSource.ts` has a specific honest failure
message for MKV/AVI/WMV/FLV: they often hold a codec the browser does not ship.
Row 24 is about exactly that, and it must not promise success.

**The GIF maker** (`GifMaker.tsx`) exposes width, frame rate, colour count,
dithering, and loops for ever. Defaults are 480 px, 15 fps, 5 seconds from 0.
It **measures the finished size before you export** and steps frame rate down,
then width, to hit a size target. This measurement is the cluster's whole hook.

**GIF export from the video *editor* is still not wired.** §G.4 of wave one
stands. The GIF tool is `/video/gif/` and that is the only place to send anyone.

**A stream-copy path DOES exist, in exactly one place.** `src/video/mp4/remux.ts`
copies compressed samples between MP4 and MOV containers with no decoder at
all — bit-identical picture and sound, no generational loss — and handles edit
lists and AAC priming correctly. It is wired into `RebuildVideo.tsx` and nothing
else, so it is reachable only at `/video/rebuild/`, which is an unlisted,
`noindex` workbench that nothing links to.

What this means for your writing: **"this tool re-encodes" is true and sayable
of `/video/trim/`, `/video/convert/` and `/video/edit/`. "Nothing here can
stream-copy" is false — do not write it.** Scope every re-encoding claim to the
tool you are discussing. Do not link `/video/rebuild/` from an article; it is
deliberately unlisted. This supersedes `docs/content-plan.md` §G.4 item 3, which
predates the module.

**The upscaler is Lanczos3, not a model.** `src/editor/upscale.ts`. No AI, no
model download, nothing invented. It cannot recover detail that was never
captured. Never imply otherwise.

**Offline claims must be scoped to after page load.** See §G.7 of wave one. "Once
the page has loaded you can disconnect and keep working" is true and verifiable.
"Works offline" unscoped is false — there is no service worker.

**The image converter writes JPEG, PNG, WebP, AVIF, BMP and ICO.** ICO with
selectable entry sizes `[16, 32, 48, 64, 128, 256]` (`src/editor/encode.ts`).
That is what makes cluster N7 possible. No RAW, no SVG, no TIFF, no GIF output.

**Batch input exists in these photo tools only:** Convert, Collage, Heic,
Metadata, ToPdf, Rotate, Resize, Watermark. Assume nowhere else.

**If a claim is not in this section, in §D/§G of wave one, or in a source file
you opened yourself, you do not make it.** Open the tool under
`src/components/tools/`, `src/components/videotools/`, `src/editor/` or
`src/video/` and confirm. A guide that promises a button the reader cannot find
is worse than no guide, and on a site whose entire pitch is that its claims are
checkable it is worse still.

### 0.4 House style

From the four published articles, which are the model:

- 1,200–1,800 words. Below 800 `seo-check.ts` fails you.
- Second person. No hype. No "in today's digital world".
- **A named trade-off, stated honestly, in every article.** This is the house
  signature. "You cannot have both; here is which to give up."
- `##` headings written as sentences, not keyword strings. Body starts at `##` —
  the frontmatter title is the only `h1`.
- The tool link dropped mid-sentence where the reader needs it, not bolted on at
  the end.
- Lead with the refusal where the honest answer is no. `fix-a-blurry-photo` is
  the model: it opens by saying motion blur destroys information that cannot be
  recovered, and is differentiated from every AI-unblur page by being true.
- **Vary the shape.** Wave one's §E.4 warning applies double now: 100 articles
  with identical H2 counts, identical FAQ counts and identical length read as
  templated no matter how good each one is. Some rows below are explainers with
  no procedure and no `howTo`. Some are decision trees. Some are 900-word single
  answers. Keep them different on purpose.
- `faq` and `howTo` are not decoration. A `howTo` on an article with no procedure
  is structured-data spam and Google drops rich results when the markup and the
  visible page disagree. The `fm` column is a **ceiling, not a quota.** If you
  reach the end of a draft and the FAQ questions are ones no reader would ask,
  drop the block.

### 0.5 Links — 3 to 6 internal, every article

`seo-check.ts` fails below 3. The shape, per article:

- **1 up-link** to your cluster's pillar (row marked PILLAR). Mandatory, in the
  first third, in context.
- **1–3 sideways links** to siblings in your cluster, only where the reader's
  next question is real.
- **1–2 tool links** via `relatedTools`, plus **at least one inline prose link**
  to the primary tool in the sentence where it is the answer.
- **0–2 cross-wave links** into wave one's 111 articles. Use `ls
  src/content/blog/` to confirm a slug exists before you link it. A dangling
  internal link fails `scripts/check-links.mjs` and breaks the build.

No article may link to another article in a way that implies that article answers
*your* primary query. That is the cannibalisation vector.

### 0.6 Covers

All 111 existing articles share four SVG covers, which is its own signal. Each
cluster in this wave gets **one new cover SVG of its own**, which you create:

- Write it to `public/blog/<your-cluster-cover>.svg`, named in §2.
- 1200 × 630, `viewBox="0 0 1200 630"`.
- Simple, flat, genuinely illustrative of the cluster's subject — a diagram, not
  a decorative gradient.
- **The site is a LIGHT theme. Use these values, read out of
  `src/app/globals.css`:** ground `#ffffff`, ink `#16101c`, soft ink `#564d64`,
  hairline `#e6e1ee`, violet `#5a46d6`, violet tint `#ece9fc`, coral `#c75429`,
  coral tint `#fcebe3`, mint `#1f8a5b`.
- The token names in `globals.css` mislead: `--color-night` is `#ffffff` and
  `--color-bright` is the near-black ink `#16101c`. Read the values, not the
  names. An earlier version of this section gave an inverted dark palette and
  every wave-two cover written against it had to be remapped.
- The governing rule, quoted from `globals.css`: "nothing saturated touches the
  canvas surround … that one surface stays white and the colour lives in the
  chrome around it." The four wave-one covers in `public/blog/` are white-ground
  and are the reference.
- Every row in your cluster uses it, each with its **own** `cover.alt` describing
  what that article is about. Never reuse alt text.

---

## 1. What is already written — do not duplicate

111 slugs exist. The ones nearest this wave, by cluster:

- **Video:** `trim-a-video-online`, `compress-a-video-for-whatsapp`,
  `convert-mov-to-mp4`, `remove-audio-from-a-video`, `horizontal-video-to-vertical`,
  `crop-a-video-for-reels-or-tiktok`, `join-two-video-clips`,
  `add-subtitles-to-a-video`, `save-a-frame-from-a-video`, `video-formats-explained`,
  `why-browser-video-editing-is-slow`, `best-free-video-editor-no-watermark`
- **Print/DPI:** `print-sizes-in-pixels`, `what-300-dpi-actually-means`,
  `print-passport-photos-at-home`, `make-a-photo-collage`, `photos-to-one-pdf`,
  `scan-documents-with-a-phone-to-pdf`, `compress-a-scanned-document`
- **Screenshots:** `annotate-a-screenshot-with-arrows`, `numbered-steps-on-a-screenshot`,
  `redact-a-screenshot-safely`, `pixelation-is-not-redaction`, `add-text-to-a-photo`,
  `watermark-your-photos`
- **Colour:** `fix-a-dark-photo`, `fix-a-colour-cast`, `apply-a-film-look-to-a-photo`,
  `extract-a-colour-palette-from-a-photo`, `fix-a-blurry-photo`, `upscale-a-small-photo`
- **Formats:** `image-file-formats-explained`, `webp-vs-avif-vs-jpeg`, `jpg-to-webp`,
  `webp-to-jpg`, `png-to-jpg-what-you-lose`, `jpg-to-png-when-it-helps`,
  `what-is-a-webp-file`, `what-is-a-heic-file`, `transparent-png-why-white-box`

Run `ls src/content/blog/` yourself. This list is a convenience, not the record.

---

## 2. The clusters

Ten clusters, ten articles each. One agent owns one cluster end to end.

`fm` legend: **F** = `faq`, **H** = `howTo`, **F+H** = both, **—** = neither,
deliberately.

### N1 — GIF · `/video/gif/` · cover `gif-maker.svg` · dates 2027-07-08 → 2027-08-11

Category: `Video guides`. Wave one has **no GIF article at all**, and
`videoTools.tsx` records `gif maker` at 1.5M searches a month. This is the
highest-value cluster in the wave.

| # | slug | title | primary query | angle — what makes it different | fm |
| --- | --- | --- | --- | --- | --- |
| 1 | `how-to-make-a-gif-from-a-video` | How to Make a GIF From a Video | how to make a gif from a video | **PILLAR.** The whole procedure, and the one thing that goes wrong is size. Every other row links up here. | F+H |
| 2 | `why-your-gif-is-too-big` | Why Your GIF Is Too Big, and How to Fix It | gif file size too large | The arithmetic: seconds × fps × width × colours. Our tool measures before export, so the reader can stop guessing. Frame rate first, then width — that is the order the tool itself uses. | F |
| 3 | `gif-vs-mp4-which-to-send` | GIF or MP4: Which One Should You Send | gif vs mp4 | Pure explainer, no procedure. A 5 MB GIF is a 300 KB MP4. Says plainly that GIF is a bad video format that survives for social reasons. | — |
| 4 | `how-long-should-a-gif-be` | How Long Should a GIF Be? | how long should a gif be | Short by design, ~900 words. One answer: 2–6 seconds, and the reason is size, not attention. | F |
| 5 | `why-gifs-look-grainy` | Why GIFs Look Grainy and Banded | why do gifs look bad | 256 colours, median-cut palette, dithering. Technical explainer with no fix beyond "fewer colours in frame". Honest: gradients and skin tones are where it shows. | F |
| 6 | `make-a-gif-for-slack-or-discord` | Make a GIF That Slack or Discord Will Accept | gif for slack | Built around the platform upload caps and the autoplay rules. Verify any cap against the platform's own help page on the day you write, or omit the figure and write the method. | F+H |
| 7 | `screen-recording-to-gif` | Turn a Screen Recording Into a GIF | screen recording to gif | Screen content is flat colour and text, which is the *best* case for GIF — the opposite of the advice in row 5. Say why. | H |
| 8 | `gif-frame-rate-explained` | GIF Frame Rate: What 15 fps Actually Buys You | gif frame rate | One concept, properly. Why 15 is the default, why 24 rarely helps, why 10 is fine for screen capture. | — |
| 9 | `make-a-gif-that-loops-cleanly` | How to Make a GIF Loop Cleanly | how to make a gif loop | Technique, not settings: pick a range whose first and last frame match. Nothing in the tool does this for you and we should not pretend otherwise. | F+H |
| 10 | `gif-in-an-email-signature` | Putting a GIF in an Email Signature | gif email signature | Mostly a refusal: Outlook renders the first frame only, and many clients block it. The honest answer is usually "do not". | F |

### N2 — Video file size · `/video/compress/` · cover `video-size.svg` · dates 2027-08-12 → 2027-09-15

Category: `Video guides`. Wave one has only `compress-a-video-for-whatsapp`. Do
not re-answer WhatsApp.

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 11 | `why-is-my-video-file-so-big` | Why Is My Video File So Big? | why are video files so big | **PILLAR.** Vocabulary: bitrate, resolution, frame rate, duration, codec. Teaches nothing procedural. Every row links up here. | F |
| 12 | `compress-a-video-to-25-mb` | How to Compress a Video to 25 MB | compress video to 25mb | The commonest hard cap in the wave. Arithmetic shown so the reader can check it. | F+H |
| 13 | `compress-a-video-for-discord` | Compress a Video for Discord's Upload Limit | compress video for discord | Verify the current cap on the day you write or write the method without a number. | F+H |
| 14 | `compress-a-video-for-email` | How to Send a Video That Is Too Big to Email | video too big to email | Framed around the total-attachment cap, so the real answer is often a link, not a smaller file. Different arithmetic from row 12. | F |
| 15 | `video-bitrate-explained` | Video Bitrate Explained, With Numbers | what is video bitrate | Pure explainer. The one article that defines the term the rest of the cluster uses. | — |
| 16 | `compress-a-screen-recording` | How to Compress a Screen Recording | compress screen recording | Screen content compresses differently from camera footage — flat regions, no grain. Lower bitrate goes further. Opposite advice from row 18. | H |
| 17 | `resolution-vs-file-size-in-video` | Does Lowering Resolution Shrink a Video? | video resolution file size | Answers a yes-but. Halving each dimension quarters the pixels but does not quarter the file, because bitrate is set, not derived. | F |
| 18 | `compress-an-iphone-video` | How to Make an iPhone Video Smaller | compress iphone video | Device-specific: 4K60 and HEVC defaults, and the camera setting that prevents the problem. The only row where the fix is partly in iOS Settings. | F+H |
| 19 | `compress-a-video-for-a-website` | Compressing Video for a Web Page | compress video for website | Different constraint: not a cap but load time. Covers why a muted looping background clip is the one case for a very low bitrate. | F |
| 20 | `compress-a-video-without-losing-quality` | Compress a Video Without Losing Quality (Mostly) | compress video without losing quality | Quality-first, not size-first — the inverse of row 12. Leads by saying the phrase is mostly a lie, then explains what is genuinely near-free. | F |

### N3 — Containers & codecs · `/video/convert/` · cover `video-formats.svg` · dates 2027-09-16 → 2027-10-20

Category: `Video guides`. Wave one has `convert-mov-to-mp4` and
`video-formats-explained` — read both first; row 21 must not restate row
`video-formats-explained`. Narrow it to the container/codec distinction only.

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 21 | `container-vs-codec` | Container or Codec: Why .mp4 Tells You Little | container vs codec | **PILLAR.** One idea: the extension names the box, not what is inside it. This is why two .mp4 files behave differently. | F |
| 22 | `convert-webm-to-mp4` | How to Convert WebM to MP4 | webm to mp4 | Transactional. The commonest real conversion, because browsers record WebM and everything else wants MP4. | H |
| 23 | `convert-mp4-to-webm` | How to Convert MP4 to WebM, and When To | mp4 to webm | The reverse, and rarer — it is for the web, not for sharing. Says when it is the wrong move. | F |
| 24 | `why-your-mkv-or-avi-wont-convert` | Why Your MKV or AVI Will Not Convert in a Browser | mkv to mp4 browser | **A refusal article.** `useVideoSource.ts` has a specific failure message for these. Explain the codec the browser does not ship, and send the reader to a desktop tool. Do not promise success. This is the most honest article in the wave and it will rank because nothing else says it. | F |
| 25 | `h264-vs-h265` | H.264 or H.265: Which to Export | h264 vs h265 | Explainer. H.265 halves the size and is refused by half the places you will send it. Compatibility beats efficiency for anything you hand to someone else. | — |
| 26 | `why-your-video-wont-play` | Why Your Video Will Not Play | video won't play | Diagnostic tree by symptom — no picture, no sound, nothing at all — not a how-to. | F |
| 27 | `mp4-vs-mov` | MP4 or MOV: What Actually Differs | mp4 vs mov | Short explainer. Nearly the same box; the difference is who made it and what else they put in. | F |
| 28 | `convert-a-video-for-powerpoint` | Getting a Video to Play in PowerPoint | video for powerpoint | Specific, high-intent, and the answer is nearly always "re-encode to H.264 MP4". Narrow and complete. | H |
| 29 | `what-is-webm` | What Is a WebM File? | what is webm | Reference piece matching wave one's `what-is-a-webp-file` shape. | F |
| 30 | `convert-drone-and-action-camera-video` | Converting Drone and Action Camera Footage | convert gopro video | `.MTS`, `.m2ts` and high-bitrate MP4 are in our accept list. Covers why these files are huge and why the first step is usually trimming, not converting. | F |

### N4 — Audio from video · `/video/audio/` · cover `video-audio.svg` · dates 2027-10-21 → 2027-11-24

Category: `Video guides`. Wave one has `remove-audio-from-a-video` — do not
re-answer muting as a procedure; row 34 approaches it from the posting side.

**Read §0.3 on MP3 before writing anything in this cluster.**

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 31 | `extract-the-audio-from-a-video` | How to Extract the Audio From a Video | extract audio from video | **PILLAR.** The procedure, and the format choice, honestly. | F+H |
| 32 | `video-to-mp3-the-honest-answer` | Video to MP3: What You Actually Get | video to mp3 | **The cluster's best row.** No browser ships an MP3 encoder; we give you M4A, which holds AAC, and everything that asked for an MP3 accepts it. Every competitor silently uploads your file to do this. Say so, and say we do not. | F |
| 33 | `m4a-vs-wav` | M4A or WAV: Which to Save | m4a vs wav | Explainer. Lossy and small against lossless and enormous — WAV is 48 kHz × 2 bytes × 2 channels and the arithmetic is worth showing. | — |
| 34 | `mute-a-video-before-posting` | How to Post a Video With the Sound Removed | remove sound from video | Approaches muting from *why* — background noise, copyrighted music, privacy — not from the button. Links to wave one's `remove-audio-from-a-video` for the procedure rather than repeating it. | F |
| 35 | `audio-from-a-lecture-recording` | Getting the Audio Out of a Lecture Recording | extract audio from lecture video | Use-case piece: long duration, speech, and why WAV is the wrong pick here despite being "better". | H |
| 36 | `what-is-an-m4a-file` | What Is an M4A File? | what is m4a | Reference piece. M4A is a container holding AAC; it is not a lesser MP3. | F |
| 37 | `audio-file-for-a-transcript` | Preparing Audio for Transcription | audio file for transcription | What transcription services actually want, and why the smallest file is not the goal. | F |
| 38 | `why-your-video-has-no-sound` | Why Your Video Has No Sound | video has no sound | Diagnostic. Covers the case where the audio track is a codec the browser will not decode — which our own tool surfaces. | F |
| 39 | `how-big-is-an-audio-file` | How Big Will the Audio File Be? | audio file size calculator | Pure arithmetic, short. Our tool shows the estimate before export; this explains where the number comes from. | — |
| 40 | `save-the-sound-from-a-voice-memo-video` | Saving the Sound From a Phone Video | get audio from phone video | Narrow and practical: the phone recorded a moment and you want the sound of it. Different reader from row 35. | H |

### N5 — Aspect ratio & vertical video · `/video/vertical/` · cover `video-ratio.svg` · dates 2027-11-25 → 2027-12-29

Category: `Video guides`. **Highest cannibalisation risk in the wave.** Wave one
has `horizontal-video-to-vertical` AND `crop-a-video-for-reels-or-tiktok`. Read
both before writing. No row here may be a better answer to "how do I make my
video vertical" than the existing article. Every row below is deliberately about
something else.

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 41 | `video-aspect-ratios-explained` | Video Aspect Ratios Explained | video aspect ratio | **PILLAR.** Vocabulary only — 16:9, 9:16, 1:1, 4:5 — and what each is for. Teaches nothing procedural, which is what keeps it off the existing articles' queries. | F |
| 42 | `safe-zones-in-vertical-video` | Where Not to Put Text in a Vertical Video | vertical video safe zone | The platform UI covers the top and bottom of your frame. Nothing in wave one covers this. Verify any figure on the day you write. | F |
| 43 | `square-video-for-a-feed-post` | Square Video: When 1:1 Beats 9:16 | square video size | Argues *against* the default. 1:1 takes more feed height than 16:9 and survives being reposted anywhere. | — |
| 44 | `letterbox-or-crop-when-reframing` | Letterbox or Crop: Reframing Without Ruining It | letterbox vs crop video | The actual decision behind reframing, stated as a trade-off: lose the edges or lose the screen space. | F |
| 45 | `why-your-video-got-cropped-weirdly` | Why the Platform Cropped Your Video | instagram cropped my video | Diagnostic, post-failure. Covers automatic centre-cropping and why the subject must be centred before upload. | F |
| 46 | `vertical-from-a-screen-recording` | Making a Screen Recording Fit a Vertical Frame | screen recording vertical | A genuinely hard case — screen content is wide and text-heavy, so cropping destroys it. The honest answer is often letterbox. | H |
| 47 | `blurred-bars-or-black-bars` | Blurred Bars or Black Bars Behind a Video | blurred background video | Explains the look, and says plainly whether our tool does it — check `MakeVertical.tsx` before you write a word of this and write what it actually offers. | F |
| 48 | `youtube-shorts-requirements` | What YouTube Shorts Actually Requires | youtube shorts size | Verify every figure against YouTube's own help page on the day you write. §D.10 of wave one records how this went wrong before. | F |
| 49 | `shoot-video-so-it-reframes-well` | Shooting Video That Will Survive Reframing | how to shoot video for reels | A *camera* article, not an editing one. Headroom, centred subject, nothing important at the edges. Pairs with the cluster instead of repeating it. | — |
| 50 | `four-five-the-forgotten-ratio` | 4:5, the Ratio Most People Forget | 4:5 video | Narrow and specific. Takes more feed height than square without being a full vertical commitment. | F |

### N6 — Trimming & clip surgery · `/video/trim/` · cover `video-trim.svg` · dates 2027-12-30 → 2028-02-02

Category: `Video guides`. Wave one has `trim-a-video-online` (the pillar query)
and `join-two-video-clips`. **Row 51 is your up-link target — you are a spoke
cluster hanging off an existing article.** Use `trim-a-video-online` as the
pillar for rows 52–60, and make row 51 a sibling, not a replacement.

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 51 | `cut-the-middle-out-of-a-video` | How to Cut the Middle Out of a Video | cut middle of video | The job the existing trim article does not cover: two cuts and a join, not one range. Check whether `/video/trim/` does this in one pass or whether it takes two passes, and say which. | F+H |
| 52 | `split-a-video-into-parts` | How to Split a Video Into Parts | split a video | Driven by upload length caps. Different goal from trimming: you are keeping all of it. | H |
| 53 | `shorten-a-video-to-a-time-limit` | Cutting a Video Down to a Time Limit | shorten a video | The constraint is a number of seconds, not a moment. Covers what to cut first. | F |
| 54 | `remove-dead-air-from-a-recording` | Cutting the Dead Air Out of a Recording | remove silence from video | Technique piece: where the pauses actually are and why cutting on them sounds natural. | H |
| 55 | `why-trimming-re-encodes-here` | Why Trimming a Video Re-encodes It | trim video without re-encoding | **Honest and differentiating.** `export.ts` decodes, composites and re-encodes every time, so `/video/trim/`, `/video/convert/` and `/video/edit/` all re-encode. Explain what a true stream copy is, why these tools are not one, and what re-encoding buys instead. **Scope the claim to the tool, not to the codebase — see §0.3.** | F |
| 56 | `top-and-tail-a-screen-recording` | Topping and Tailing a Screen Recording | trim start and end of video | The commonest real trim: cut the fumbling at both ends. Narrow and complete. | H |
| 57 | `make-a-clip-from-a-long-recording` | Pulling One Clip Out of a Long Recording | cut a clip from a video | Finding the moment, not cutting it — scrubbing, and why you should cut wide then tighten. | — |
| 58 | `trim-a-video-for-twitter-x` | Trimming a Video to Fit X's Limit | twitter video length | Verify the current limit on the day you write, or write the method and omit the number. | F |
| 59 | `why-trimming-made-the-file-bigger` | Why Your Trimmed Video Got Bigger | trimmed video larger file | A real and confusing outcome: re-encoding at a higher bitrate than the source. Nothing else on the web explains this plainly. | F |
| 60 | `trim-a-video-on-a-phone` | Trimming a Video on a Phone, in the Browser | trim video on phone | Device-framed. The browser tool works on a phone and the native apps are inconsistent. Confirm the mobile behaviour before claiming it. | H |

### N7 — Favicons, icons & avatars · `/photo/convert/`, `/photo/resize/`, `/photo/crop/` · cover `icons-favicons.svg` · dates 2028-02-03 → 2028-03-08

Category: `File formats` for rows 61–65 and 70; `Photo guides` for 66–69.

Possible because `src/editor/encode.ts` writes **ICO** with entry sizes
`[16, 32, 48, 64, 128, 256]`. Wave one has no favicon article. Confirm the ICO
behaviour in source before you describe the UI.

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 61 | `how-to-make-a-favicon` | How to Make a Favicon | how to make a favicon | **PILLAR.** The whole job, with our ICO export. High-demand head term with no article behind it. | F+H |
| 62 | `favicon-sizes-explained` | Which Favicon Sizes You Actually Need | favicon sizes | Reference. 16, 32, 48 in the ICO; 180 for Apple; 192 and 512 for a manifest. **Do not claim we ship this set — verified 2026-12-31, we do not.** `src/app/icon.png` is a single 256×256, `apple-icon.png` is 180×180, `manifest.ts` lists only 192 and 512, and there is no `favicon.ico` at all. Build the worked example on what is actually there and make the two absences the interesting part. | F |
| 63 | `what-is-an-ico-file` | What Is an ICO File? | what is an ico file | Reference piece. An ICO is a container holding several sizes, which is the thing nobody explains. | — |
| 64 | `make-an-app-icon-from-a-logo` | Turning a Logo Into an App Icon | app icon from logo | Different constraint from a favicon: safe margins, no transparency, and the launcher composites whatever you give it. | H |
| 65 | `png-to-ico` | How to Convert a PNG to ICO | png to ico | Transactional and narrow. Pairs with row 61 as the procedure to its explainer. | H |
| 66 | `make-a-profile-picture-from-a-photo` | Making a Profile Picture From a Photo | make a profile picture | Crop to square, centre the face, and the circle mask every platform applies. | F+H |
| 67 | `why-your-logo-looks-blurry-small` | Why Your Logo Goes Blurry at Small Sizes | logo blurry small | Explainer with a real refusal: detail that is 1 px wide cannot survive. Redraw, do not resize. Links to the upscaler honestly — Lanczos3 cannot invent what was never there. | F |
| 68 | `make-a-logo-fit-a-square-avatar` | Fitting a Wide Logo Into a Square Avatar | logo square avatar | The specific problem of a wordmark in a circle. The answer is usually a mark, not the wordmark. | — |
| 69 | `image-sizes-for-an-email-signature` | Image Sizes for an Email Signature | email signature image size | Narrow, practical, and the constraints are retina scaling and clients that block images. | F |
| 70 | `what-is-a-bmp-file` | What Is a BMP File, and Why Do You Have One? | what is a bmp file | Reference. We write BMP because the browser has no encoder for it and we wrote the bytes ourselves — a detail worth telling. | — |

### N8 — Print, paper & PDF · `/photo/pdf/`, `/photo/collage/`, `/photo/resize/` · cover `print-paper.svg` · dates 2028-03-09 → 2028-04-12

Category: `Photo guides`, except rows 76 and 78 which are `File formats`.
Wave one covers DPI, print sizes in pixels, passport print sheets, collages and
photos-to-PDF. **Read all seven listed in §1 before writing.** Every row here is
about paper geometry or multi-page assembly, not about DPI as a concept.

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 71 | `why-your-print-came-out-cropped` | Why Your Print Came Out Cropped | photo print cropped | **PILLAR for this cluster.** A 3:2 photo on 4:6 paper fits; on A4 it does not. The mismatch nobody explains. | F |
| 72 | `print-a-photo-on-a4` | Printing a Photo on A4 Properly | print photo on a4 | A4 is 1:1.41 and no camera shoots that. Covers the margin arithmetic. | H |
| 73 | `make-a-contact-sheet` | How to Make a Contact Sheet | contact sheet | Our collage tool does this; a contact sheet is a specific use of it with a different goal — reviewing, not displaying. | H |
| 74 | `photos-to-pdf-for-an-application` | Turning Photos Into a PDF an Office Will Accept | documents to pdf for application | Use-case framing: order, orientation, and the size cap. Different reader from wave one's `photos-to-one-pdf`. | F+H |
| 75 | `make-an-id-card-print-sheet` | Printing ID Photos Several to a Sheet | print id photos sheet | Print geometry for non-passport ID sizes. Complements, does not repeat, `print-passport-photos-at-home`. | H |
| 76 | `pdf-page-size-explained` | PDF Page Sizes, and Why Yours Is Wrong | pdf page size | Reference. Points, A4 against Letter, and why a PDF made from photos has no inherent size until you give it one. | F |
| 77 | `print-resolution-for-a-poster` | What Resolution a Poster Actually Needs | poster print resolution | A refusal of the 300 DPI rule: viewing distance governs, and a poster seen from two metres does not need 300. Deliberately contradicts the received advice, correctly. | F |
| 78 | `why-your-pdf-is-huge` | Why Your PDF Is Enormous | pdf file size too big | Diagnostic. A PDF of photos is the photos plus overhead — compress before assembling, not after. | F |
| 79 | `combine-receipts-into-one-pdf` | Combining Receipts Into One PDF | combine receipts pdf | Narrow, high-intent, expenses-shaped. Greyscale and legibility, not fidelity. | H |
| 80 | `wallet-and-small-print-sizes` | Wallet Prints and Other Small Sizes | wallet size photo | Reference table of small print sizes in mm and pixels. Short. | — |

### N9 — Screenshots & documentation · `/photo/annotate/`, `/photo/add-text/`, `/photo/crop/` · cover `screenshots-docs.svg` · dates 2028-04-13 → 2028-05-17

Category: `Photo guides`, except row 86 which is `File formats`.
Wave one has six near neighbours — see §1. **Row 85 of the first draft of this
plan was cut for overlapping `redact-a-screenshot-safely`.** Do not reinstate a
redaction row; link to the existing one instead.

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 81 | `screenshots-that-explain-something` | Taking a Screenshot That Explains Something | how to take a good screenshot | **PILLAR.** Composition before annotation: what to include, what to crop, what to zoom. The thinking the other rows assume. | — |
| 82 | `write-a-bug-report-with-screenshots` | Screenshots That Make a Bug Report Useful | bug report screenshot | Audience-specific: what a developer needs to see, including the URL bar and the console. | F |
| 83 | `make-a-how-to-guide-with-screenshots` | Building a How-To Guide Out of Screenshots | how to guide with screenshots | Multi-image consistency — same width, same crop, same annotation style. Links to the numbered-steps article rather than repeating it. | H |
| 84 | `crop-a-screenshot-to-what-matters` | Cropping a Screenshot Down to What Matters | crop a screenshot | The single highest-leverage edit, and the one people skip. Short and opinionated. | H |
| 85 | `highlight-part-of-a-screenshot` | How to Highlight Part of a Screenshot | highlight part of screenshot | Spotlight, box, arrow, dim-the-rest — which to use when. Distinct from redaction, which hides; this reveals. | F |
| 86 | `screenshot-png-or-jpg` | Should a Screenshot Be PNG or JPG? | screenshot png or jpg | Decisive: PNG, because screens are flat colour and text, and JPEG rings around letterforms. One of the few places the answer is not "it depends". | F |
| 87 | `add-a-caption-to-an-image` | Adding a Caption to an Image | add caption to photo | Typography, contrast and where captions get cut off when reposted. | H |
| 88 | `make-a-before-and-after-image` | Making a Before-and-After Image | before and after photo | Alignment is the whole job: same crop, same size, same exposure, or the comparison lies. | H |
| 89 | `annotate-a-photo-for-a-claim` | Annotating a Photo for an Insurance Claim | annotate photo for insurance | Evidence-shaped: do not alter the image, annotate a copy, keep the original with its metadata. Bridges to wave one's privacy cluster. | F |
| 90 | `screenshots-for-an-app-listing` | Screenshots for an App Store Listing | app store screenshot sizes | Verify any dimension against the store's own page on the day you write, or write the method. | F |

### N10 — Colour, light & consistency · `/photo/enhance/`, `/photo/filters/`, `/photo/palette/` · cover `colour-light.svg` · dates 2028-05-18 → 2028-06-21

Category: `Photo guides`. Wave one has six neighbours — see §1. Do not re-answer
"my photo is too dark" or "my photo has a colour cast".

| # | slug | title | primary query | angle | fm |
| --- | --- | --- | --- | --- | --- |
| 91 | `what-is-white-balance` | What White Balance Actually Is | what is white balance | **PILLAR.** The concept behind half this cluster and behind wave one's colour-cast article. Vocabulary only. | F |
| 92 | `fix-an-overexposed-photo` | Fixing an Overexposed Photo (Within Limits) | fix overexposed photo | **Leads with the refusal.** Clipped highlights hold no data — nothing recovers them. Then covers what genuinely helps. The mirror of wave one's `fix-a-dark-photo`. | F |
| 93 | `fix-a-backlit-photo` | Fixing a Backlit Photo | backlit photo fix | A different problem from a dark photo: the subject is dark and the background is correct, so a global exposure lift ruins it. | H |
| 94 | `make-a-photo-black-and-white` | Making a Photo Black and White Properly | convert photo to black and white | Desaturating is the bad way. Contrast carries a mono image, and that is a different edit. | H |
| 95 | `what-a-lut-actually-is` | What a LUT Actually Is | what is a lut | Explainer. A lookup table mapping colour to colour — not a filter, not magic. Supports wave one's film-look article without repeating it. | — |
| 96 | `brand-colours-from-an-image` | Pulling Brand Colours Out of an Image | get brand colors from image | Our palette tool gives hex codes; this is about choosing from them, and about why the dominant colour is rarely the right one. | F |
| 97 | `colour-contrast-for-accessibility` | Checking Colour Contrast for Accessibility | colour contrast checker | **Strongest row in the cluster.** Take hex from the palette tool into a WCAG ratio. Genuinely useful, genuinely different, and nothing in either wave touches it. | F+H |
| 98 | `consistent-product-photos` | Making a Set of Product Photos Match | consistent product photos | Set-level, not image-level: same white balance, same exposure, same background. The work is in shooting, and the article says so. | H |
| 99 | `why-your-photo-looks-different-everywhere` | Why Your Photo Looks Different on Every Screen | photo looks different on phone | Colour profiles, brightness, and why you cannot fix this by editing harder. Partly a refusal. | F |
| 100 | `enhance-without-overdoing-it` | Making a Photo Better Without Overcooking It | how to enhance a photo | Restraint as the subject. Where auto-enhance helps and where it makes a photo look processed. Closes the cluster. | F |

---

## 3. Before you report back

Run these. They are not optional.

```
npx tsc --noEmit                 # your MDX does not affect this, but site.ts might
npm run build                    # validates every frontmatter block, fails loudly
```

`npm run build` is the real check: `src/lib/content.ts` validates your
frontmatter and names the file, the line and the key on anything malformed, and
`scripts/check-links.mjs` fails on a dangling internal link. **Drafts are
excluded from a production build**, so a build passing does not prove your
articles parse. To check them, temporarily run `next dev` or flip one to
`draft: false`, verify, and flip it back. Never leave a row at `draft: false`.

Report: the rows you wrote, any row you dropped and why, any claim you could not
verify and therefore left out, and any place where this plan was wrong.

**If this plan tells you something the source code contradicts, the source code
wins — and say so in your report.** Three of wave one's blocker resolutions were
corrected by writers who opened the file instead of trusting the note. That is
the behaviour that makes 211 articles defensible.
