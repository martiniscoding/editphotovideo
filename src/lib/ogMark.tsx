import { readFileSync } from "node:fs";
import { join } from "node:path";

/* The brand mark for the three social cards, so a change to the logo does not
   have to be made in three places and cannot half-land.
 *
 * Satori has no filesystem and no network, so the PNG is inlined as a data
 * URL. The read happens once per build at module load, not once per card: the
 * blog route alone renders one image per post.
 */
const inline = (file: string) =>
  `data:image/png;base64,${readFileSync(
    join(process.cwd(), "public", file),
  ).toString("base64")}`;

const markSrc = inline("epv-mark.png");

/** The cat with the photo frame and the clapperboard: the whole logo. */
export const ogLockupSrc = inline("epv-lockup.png");

/** The cat and the domain, as every card's top-left corner. */
export function OgMark() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={markSrc} alt="" width={66} height={66} />
      <div
        style={{
          display: "flex",
          fontSize: 36,
          fontWeight: 700,
          letterSpacing: "-0.02em",
          color: "#16101c",
        }}
      >
        <span>editphotovideo</span>
        {/* Satori puts a 12px word space between two spans whatever the
            display mode, and the domain has to read as one word. The pull
            leaves the period its own sidebearing and no more. */}
        <span style={{ color: "#c75429", marginLeft: -8 }}>.com</span>
      </div>
    </div>
  );
}
