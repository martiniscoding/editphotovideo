/**
 * The board: where several open photographs sit relative to one another.
 *
 * Every open image gets a rectangle in one shared world space, measured in the
 * same units the editor already uses for a single photo — geometry pixels. The
 * canvas then draws the whole board under one pan and one zoom, which is what
 * lets the existing tools keep working untouched: the active photo's rectangle
 * is exactly the frame the single-image code used to assume, just offset.
 *
 * Images are laid out at their natural size rather than scaled to a common
 * height. A board that silently resized photographs would make two pictures
 * look like the same size when they are not, and this is an editor where that
 * difference matters.
 */

export type BoardItemSize = { id: string; w: number; h: number };
export type Slot = { id: string; x: number; y: number; w: number; h: number };
export type Board = { slots: Slot[]; w: number; h: number };

/** Gap between neighbours, in world units: generous enough to read as separate. */
function gapFor(sizes: BoardItemSize[]) {
  const biggest = sizes.reduce((m, s) => Math.max(m, s.w, s.h), 0);
  return Math.max(40, Math.round(biggest * 0.06));
}

/**
 * A row for two or three photos, and a squarish grid beyond that, so a dozen
 * open images stay reachable without panning a mile sideways.
 */
export function columnsFor(n: number) {
  if (n <= 3) return Math.max(1, n);
  return Math.ceil(Math.sqrt(n));
}

/**
 * Row-major, every row as tall as its tallest member, each photo centred in
 * its row. Returns slots in the order given, plus the board's total size.
 */
export function layoutBoard(sizes: BoardItemSize[]): Board {
  if (!sizes.length) return { slots: [], w: 0, h: 0 };

  const gap = gapFor(sizes);
  const cols = columnsFor(sizes.length);
  const rows: BoardItemSize[][] = [];
  for (let i = 0; i < sizes.length; i += cols) rows.push(sizes.slice(i, i + cols));

  const rowHeights = rows.map((r) => r.reduce((m, s) => Math.max(m, s.h), 0));
  const rowWidths = rows.map((r) => r.reduce((t, s) => t + s.w, 0) + gap * (r.length - 1));
  const boardW = rowWidths.reduce((m, w) => Math.max(m, w), 0);
  const boardH = rowHeights.reduce((t, h) => t + h, 0) + gap * (rows.length - 1);

  const slots: Slot[] = [];
  let y = 0;
  rows.forEach((row, ri) => {
    // Centre short rows against the widest one, so the board reads as a block.
    let x = (boardW - rowWidths[ri]) / 2;
    for (const s of row) {
      slots.push({ id: s.id, x, y: y + (rowHeights[ri] - s.h) / 2, w: s.w, h: s.h });
      x += s.w + gap;
    }
    y += rowHeights[ri] + gap;
  });

  return { slots, w: boardW, h: boardH };
}

/** The slot a world-space point falls in, topmost first. */
export function slotAt(board: Board, x: number, y: number): Slot | null {
  for (let i = board.slots.length - 1; i >= 0; i--) {
    const s = board.slots[i];
    if (x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h) return s;
  }
  return null;
}

export function slotOf(board: Board, id: string | null): Slot | null {
  if (!id) return null;
  return board.slots.find((s) => s.id === id) ?? null;
}
