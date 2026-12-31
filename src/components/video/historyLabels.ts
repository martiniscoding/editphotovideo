/**
 * Turning an undo label into something a person can read.
 *
 * `src/video/history.ts` has carried a label on every entry since round 1 and
 * nothing has ever shown one. The reason to show them now is not polish: the
 * user research found that the deepest failure in this whole category is loss
 * of trust in state — *"the whole draft then disappeared"*, *"the undo button
 * completely restarts"*. An undo that names what it undid is the cheapest
 * possible evidence that the editor knows where it is.
 *
 * Most labels in the codebase are already written for a human ("Crop ratio",
 * "Remove silent gaps", "Move clip") because the panels pass prose. The few
 * that are not come from `useEditor`, where the label doubles as the *coalesce
 * key*: `split-1764…` has to be unique so that two splits half a second apart
 * stay two undo steps rather than merging into one. That uniqueness is load
 * bearing, so the machine part is stripped here at read time rather than
 * removed at write time.
 */

/** Labels `useEditor` makes unique with a timestamp or an id, and their prose. */
const MACHINE: Record<string, string> = {
  import: "Add media",
  split: "Split",
  delete: "Delete",
  duplicate: "Duplicate",
  paste: "Paste",
  // `preview()` opens a gesture under `drag-<time>`; the gesture may be a crop,
  // a trim or a clip move, and by the time it is in the stack we no longer
  // know which. "Change" is vague but it is not wrong, which beats a guess.
  drag: "Change",
};

/** Labels that name a state rather than an action, so they never list. */
const NOT_AN_ACTION = new Set(["open", "reset", "edit", ""]);

/**
 * One undo entry's label as a sentence fragment that completes "Undo …".
 * Returns null for the entries that are not user actions at all, so a caller
 * can fall back to a generic word instead of printing "Undo open".
 */
export function humanLabel(raw: string): string | null {
  const label = raw.trim();
  if (NOT_AN_ACTION.has(label)) return null;

  // `split-1764329…`, `import-a7f3k`: everything up to the first dash is the
  // verb, the rest is the uniqueness.
  const dash = label.indexOf("-");
  if (dash > 0) {
    const verb = MACHINE[label.slice(0, dash)];
    if (verb) return verb;
  }
  if (MACHINE[label]) return MACHINE[label];
  if (label === "rename") return "Rename";

  // Everything else was written by a panel as prose. Capitalise only the
  // first character: "chroma key" would become "Chroma Key" under title case,
  // and the house style is sentence case everywhere.
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The same thing with a safe fallback, for a button that must say something. */
export function humanLabelOr(raw: string, fallback = "the last change"): string {
  return humanLabel(raw) ?? fallback;
}
