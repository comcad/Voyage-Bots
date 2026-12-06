/**
 * What stops a shot or a spell's ball: the ground and the walls on its line. A shot leaves from 28px over the
 * shooter's feet toward where it strikes the monster, and the first foothold it crosses from the front ends it there.
 */

const sideOf = (f, x, y) => (f.x2 - f.x1) * (y - f.y1) - (f.y2 - f.y1) * (x - f.x1);
/** A path exactly through the corner where a ends and b begins has met them when it ends up behind them. */
function cornered(a, b, x, y) {
  const turn = (b.y2 - a.y1) * (a.x2 - a.x1) - (a.y2 - a.y1) * (b.x2 - a.x1);
  return turn < 1 ? sideOf(a, x, y) > 0 || sideOf(b, x, y) > 0 : sideOf(a, x, y) > 0 && sideOf(b, x, y) > 0;
}

/**
 * Where a shot from (sx, sy) to (ex, ey) is stopped: the nearest foothold it crosses from in front to behind (or onto
 * it), between its ends. A floor or slope (running left to right) stops it whatever its group; any other foothold only
 * in group 0 or the shooter's group `zMass` (that of the floor they last stood on). Exactly through a corner it is
 * stopped when it ends up behind the two footholds there; through a free end it isn't. Null: nothing stops it.
 */
export function shotStop(fh, sx, sy, ex, ey, zMass = 0) {
  const dx = ex - sx, dy = ey - sy;
  if (!dx && !dy) return null;
  const lx = Math.min(sx, ex), hx = Math.max(sx, ex), ly = Math.min(sy, ey), hy = Math.max(sy, ey);
  let num = 2, den = 1, found = false;
  for (const f of fh.near(lx, hx)) {
    if ((f.x1 < lx && f.x2 < lx) || (f.x1 > hx && f.x2 > hx) || (f.y1 < ly && f.y2 < ly) || (f.y1 > hy && f.y2 > hy)) continue;
    const fdx = f.x2 - f.x1, fdy = f.y2 - f.y1;
    if (fdx <= 0 && f.zMass !== 0 && f.zMass !== zMass) continue;
    const s0 = fdx * (sy - f.y1) - fdy * (sx - f.x1), s1 = fdx * (ey - f.y1) - fdy * (ex - f.x1);
    if (s0 > 0 || s1 < 0 || (s0 === 0 && s1 === 0)) continue;
    const c0 = (f.y1 - sy) * dx - (f.x1 - sx) * dy, c1 = (f.y2 - sy) * dx - (f.x2 - sx) * dy;
    if ((c0 < 0 && c1 < 0) || (c0 > 0 && c1 > 0)) continue;
    if (c0 === 0) { const q = fh.get(f.prev); if (!q || !cornered(q, f, ex, ey)) continue; }
    else if (c1 === 0) { const q = fh.get(f.next); if (!q || !cornered(f, q, ex, ey)) continue; }
    // how far along the shot: |s0| out of |f x d|; the nearest wins
    const n = Math.abs(s0), d = Math.abs(fdy * dx - fdx * dy);
    if (d * num > n * den) { num = n; den = d; found = true; }
  }
  return found ? { x: Math.trunc(sx + (dx * num) / den), y: Math.trunc(sy + (dy * num) / den) } : null;
}

/**
 * Where a line across `area` strikes a body box: the area pulled onto the body (at least a pixel in), then the middle
 * of where the two meet.
 */
export function hitPoint(b, area) {
  let { left, right, top, bottom } = area;
  if (left >= b.right) left = b.right - 1; else if (right <= b.left) right = b.left + 1;
  if (top >= b.bottom) top = b.bottom - 1; else if (bottom <= b.top) bottom = b.top + 1;
  const l = Math.max(left, b.left), r = Math.min(right, b.right), t = Math.max(top, b.top), u = Math.min(bottom, b.bottom);
  return { x: Math.trunc((l + r) / 2), y: Math.trunc((t + u) / 2) };
}

/** Whether a shot from someone standing at (x, y) (feet) toward a monster's body box is stopped short of it. */
export function shotBlocked(fh, x, y, box, zMass = 0) {
  const sx = Math.round(x), sy = Math.round(y) - 28;
  // (the shot's line runs on past the body: it strikes the middle of the part of the body across its height)
  const line = { left: Math.min(sx, box.left), right: Math.max(sx, box.right), top: sy, bottom: sy + 1 };
  const h = hitPoint(box, line);
  return !!shotStop(fh, sx, sy, h.x, h.y, zMass);
}
