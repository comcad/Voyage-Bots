/**
 * Swimming to a spot, as a player does it: off the floor with a jump, then strokes (the jump key) while below the
 * spot, the way across held, up held between them so it sinks back less; once above it, up held to settle slowly onto
 * it (nothing, or down, when well above). The keys for one step. Both the ways round a map (nav.mjs, which tries it to
 * find where it gets) and the walker (which takes them) swim by it, so a way found is a way taken.
 */
export function swimKeys(b, tx, ty) {
  const dx = tx - b.x, dir = Math.abs(dx) > 6 ? Math.sign(dx) : 0;
  if (b.fh && !b.ladder) return ty < b.y - 6 ? { jump: true, dir } : { dir };
  // below the spot's floor: up, a stroke as the last one fades (the body takes one each 300ms at most)
  if (b.y > ty + 2) return b.vy > -350 ? { dir, up: true, jump: true } : { dir, up: true };
  // above it: down when far above it and over it, nothing when a little, else up held to come down slowly
  const above = ty - b.y, over = Math.abs(dx) < 40;
  if (above > 120 && over) return { dir, down: true };
  if (above > 40 && over) return { dir };
  return { dir, up: true };
}
