// Keeps the labels of a canvas of several videos on the videos they point at.

import { textRect } from './annotations.js';

/**
 * Labels belong to the video they are on: when that video is moved or resized, they go with it
 * and stay on the same spot of the picture. An arrow belongs to the video its tip is on.
 *
 * They also stay on the same picture of that video. When the video is trimmed, or given another
 * frame with its own slider, it shows that picture on another frame of the canvas, and the
 * label moves to that frame. A label whose picture has been trimmed away stays where it is.
 *
 * Every label is worked out afresh from where it was at the last finished change, so this can
 * be called again and again while a video is being dragged.
 * @param {import('./annotations.js').LabelStore} labels the labels of the canvas; its "extra" is the canvas arrangement
 * @param {import('./sources/board.js').Board} board
 * @param {{ dx: number, dy: number, k?: number, cx?: number, cy?: number }|null} [shift]
 *   what to do with the labels that are on no video: scale them by k about (cx, cy), then move
 *   them by dx, dy (see Board.setSize)
 * @returns {number} how many labels went to another frame to stay on their picture
 */
export function carryLabels(labels, board, shift = null) {
  const before = labels.savedExtra();
  if (!before) return 0;
  labels.revertLabels();
  const now = new Map(board.tiles.map((t) => [t.id, t]));
  const videoAt = (x, y) => {
    for (let i = before.tiles.length - 1; i >= 0; i--) {
      const t = before.tiles[i];
      if (x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h) return t;
    }
    return null;
  };
  // When a faster or slower video joins or leaves, every frame of the canvas is another moment,
  // and all the labels are moved together by whoever made the change (see changeCanvas).
  const sameSpeed = board.speedOf(before.tiles) === board.fps;
  const moved = new Map();
  let followed = 0;
  for (const [frame, list] of labels.byFrame) {
    for (const a of list) {
      const was = place(a);
      const is = was ? now.get(was.id) : null;
      let to = frame;
      if (is && sameSpeed) {
        const picture = board.frameOf(was, frame);
        if (frame >= board.frameCount || board.frameOf(is, frame) !== picture) {
          to = board.whereShown(is, picture, frame) ?? frame;
          if (to !== frame) followed++;
        }
      }
      moved.set(to, [...(moved.get(to) || []), a]);
    }
  }
  labels.byFrame = moved;
  return followed;

  /** Moves one label with its video; gives back the video it was on, as it was before. */
  function place(a) {
    const arrow = a.type === 'arrow';
    const box = arrow
      ? { x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2), w: Math.abs(a.x2 - a.x1), h: Math.abs(a.y2 - a.y1) }
      : textRect(a, before.unit);
    const was = arrow
      ? videoAt(a.x2, a.y2) || videoAt(a.x1, a.y1)
      : videoAt(box.x + box.w / 2, box.y + box.h / 2) || videoAt(a.x, a.y);
    const is = was ? now.get(was.id) : null;
    if (is) {
      const toX = (x) => is.x + ((x - was.x) * is.w) / was.w;
      const toY = (y) => is.y + ((y - was.y) * is.h) / was.h;
      if (arrow) {
        a.x1 = toX(a.x1);
        a.y1 = toY(a.y1);
        a.x2 = toX(a.x2);
        a.y2 = toY(a.y2);
      } else {
        // Text keeps its size, so it is its middle that stays on the same spot.
        const cx = box.x + box.w / 2;
        const cy = box.y + box.h / 2;
        a.x += toX(cx) - cx;
        a.y += toY(cy) - cy;
      }
      return was;
    }
    if (!shift) return was;
    // On no video: move along with the group of videos, and stay on the canvas.
    const { k = 1, cx = 0, cy = 0 } = shift;
    const toX = (x) => cx + shift.dx + (x - cx) * k;
    const toY = (y) => cy + shift.dy + (y - cy) * k;
    const size = arrow ? { w: box.w * k, h: box.h * k } : box; // text keeps its size
    const mx = box.x + box.w / 2;
    const my = box.y + box.h / 2;
    const left = Math.max(0, Math.min(board.width - size.w, toX(mx) - size.w / 2));
    const top = Math.max(0, Math.min(board.height - size.h, toY(my) - size.h / 2));
    if (arrow) {
      const ox = left - Math.min(a.x1, a.x2) * k;
      const oy = top - Math.min(a.y1, a.y2) * k;
      a.x1 = a.x1 * k + ox;
      a.x2 = a.x2 * k + ox;
      a.y1 = a.y1 * k + oy;
      a.y2 = a.y2 * k + oy;
    } else {
      a.x += left - box.x;
      a.y += top - box.y;
    }
    return was;
  }
}
