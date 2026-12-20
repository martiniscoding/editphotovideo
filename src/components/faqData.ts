/**
 * Single source of truth for the FAQ: the visible section and the
 * FAQPage JSON-LD are both generated from this list, so the structured
 * data can never drift from what a visitor actually reads.
 */
export const FAQ: Array<{ q: string; a: string }> = [
  {
    q: "Is EPV really free?",
    a: "Yes. Every photo and video tool on editphotovideo.com is free to use — no trial, no locked features, no surprise at export.",
  },
  {
    q: "Do I need to create an account?",
    a: "No. There is no sign-up, no login and no email to hand over. Open editphotovideo.com and start editing. An account exists to keep your work on someone else's computer, and your work never leaves yours.",
  },
  {
    q: "Which files can I edit?",
    a: "Photos open as JPEG, PNG, WebP, GIF or AVIF and save as PNG, JPEG or WebP at full resolution. Video opens as MP4, WebM or MOV and exports as MP4 or WebM at the resolution you started with, so a 4K clip comes out as 4K.",
  },
  {
    q: "What happens to my files?",
    a: "Nothing leaves your device. EPV does the editing inside your browser, using your own processor and graphics chip, so your files are never uploaded to a server — nobody else can see them, store them or train on them.",
  },
];
