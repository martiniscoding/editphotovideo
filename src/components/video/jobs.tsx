"use client";

/**
 * The three jobs the first screen opens on.
 *
 * The editor used to open on a *file* screen — one dashed box, one "Choose a
 * video" button — and every easy editor in this market opens on a *job*
 * screen instead. Clipchamp's editor homepage asks what kind of thing you are
 * making, not which file. Apple shipped iMovie Storyboards for exactly this
 * reason and said so: people start from a template "instead of starting with
 * a blank timeline", because the blank timeline is where beginners stop. A
 * CHI paper on non-designers found the mechanism — templates work because
 * they set initial constraints, "thus mitigating the paralysis from facing
 * too many possibilities and the 'blank page' effect".
 *
 * **Which three is not a guess.** `docs/content-plan.md` cluster 10 is this
 * project's own demand research, and its priority-1 head terms are *trim
 * video online free* (row 99), *compress video for whatsapp* (100), *mov to
 * mp4* (101), *add subtitles to video free* (102) and *crop video to 9:16*
 * (103). Trim, vertical and subtitles are the three of those five that are
 * genuinely *editing*; compress and convert are export questions and are
 * answered by the destination cards in the export dialog instead.
 *
 * A job is not a mode. It picks the file, then arms the tool and opens the
 * panel the job needs — the same thing the `?tool=` / `?panel=` deep links
 * from `/video` already do, surfaced inside the editor. Everything else in
 * the editor stays exactly where it was, and "Just open the editor" skips all
 * of it for anyone who already knows what they want.
 *
 * This file is only the description of the three jobs. Carrying one out is
 * `useEditor.applyJob`, because every step of it — the selection, the tool,
 * the reframe — is editor state, and state belongs to the hook that owns it.
 */

export type JobId = "trim" | "vertical" | "captions";

export const JOB_IDS: ReadonlySet<string> = new Set<JobId>(["trim", "vertical", "captions"]);

export type Job = {
  id: JobId;
  title: string;
  sub: string;
  /** Shown once, on the banner row, after the job has been set up. */
  coach: string;
  icon: () => React.ReactElement;
};

/**
 * The vertical frame every short-form platform displays at. 1080x1920 is what
 * TikTok, Reels and Shorts all scale to, so picking anything else only costs
 * the user upload time. `useEditor.applyJob` is what installs it.
 */
export const VERTICAL_FRAME = { width: 1080, height: 1920 };

export const JOBS: Job[] = [
  {
    id: "trim",
    title: "Cut out the boring bits",
    sub: "Shorten it, or take a piece out of the middle",
    coach:
      "Drag either end of the clip to shorten it. To cut out a middle part, put the playhead there, press S twice, then select the piece and press Delete.",
    icon: IconScissors,
  },
  {
    id: "vertical",
    title: "Make it vertical",
    sub: "Full screen on a phone, for Reels, TikTok and Shorts",
    coach:
      "Upright and filling the frame — no black bars. Use Position and Scale on the right to choose what stays in shot.",
    icon: IconPhone,
  },
  {
    id: "captions",
    title: "Add subtitles",
    sub: "Write them, paste a transcript, or open an .srt",
    coach:
      "Type a line, set when it starts and ends, and it is burned into the picture at export. You can paste a whole transcript at once.",
    icon: IconCaptions,
  },
];

/* ---------------------------------------------------------------------------
   Icons

   Line art at 24px on the same grid as `vicons.tsx`, drawn here rather than
   added there because nothing else needs them.
--------------------------------------------------------------------------- */

function IconScissors() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6" cy="6" r="2.6" />
      <circle cx="6" cy="18" r="2.6" />
      <path d="M8.3 7.6 20 17M8.3 16.4 20 7" />
    </svg>
  );
}

function IconPhone() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="7.5" y="2.5" width="9" height="19" rx="2.2" />
      <path d="M10.5 5h3" />
      <path d="M3 8.5 5.5 12 3 15.5M21 8.5 18.5 12 21 15.5" />
    </svg>
  );
}

function IconCaptions() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
      <path d="M8.8 10.4a2.4 2.4 0 1 0 0 3.2M15.8 10.4a2.4 2.4 0 1 0 0 3.2" />
    </svg>
  );
}
