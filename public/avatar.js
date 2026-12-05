/**
 * A character drawn standing, from the assets' own character art: the body, head, face and hair, then each item worn,
 * each placed by its anchor points (navel, neck, brow, hand) and layered by the game's z order (Base/zmap.img).
 */
// (what failed to load, as before the page has signed in, is not kept: it is asked for again the next time)
const json = new Map(), images = new Map();
const keepIfGot = (map, key, promise) => { map.set(key, promise); promise.then((v) => { if (!v) map.delete(key); }); return promise; };
const getJson = (p) => json.get(p) || keepIfGot(json, p, fetch('/assets/' + p).then((r) => (r.ok ? r.json() : null)).catch(() => null));
const getImage = (p) => images.get(p) || keepIfGot(images, p, new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = '/assets/Character/' + p; }));
const drawing = new WeakMap();   // canvas -> the number of its newest drawing
const pad8 = (n) => String(n).padStart(8, '0');

/** The folder an item's art is in, by its kind. */
function folderOf(id) {
  const k = Math.floor(id / 10000);
  if (k === 100) return 'Cap';
  if (k >= 101 && k <= 103) return 'Accessory';
  if (k === 104) return 'Coat';
  if (k === 105) return 'Longcoat';
  if (k === 106) return 'Pants';
  if (k === 107) return 'Shoes';
  if (k === 108) return 'Glove';
  if (k === 109) return 'Shield';
  if (k === 110) return 'Cape';
  if (k >= 130 && k < 170) return 'Weapon';
  return null;
}

/** A node at a path, following the art's _uol links. */
function at(root, path) {
  let node = root;
  for (const k of path) { node = node?.[k]; }
  return node;
}
function resolve(root, base, node, depth = 0) {
  if (node && node._uol && depth < 5) {
    const parts = [...base];
    for (const s of node._uol.split('/')) { if (s === '..') parts.pop(); else parts.push(s); }
    return resolve(root, parts.slice(0, -1), at(root, parts), depth + 1);
  }
  return node;
}

let zOrder = null;
async function zmap() {
  if (zOrder) return zOrder;
  const z = await getJson('Base/zmap.img.json');
  const keys = Object.keys(z || {}).filter((k) => !k.startsWith('_'));
  zOrder = new Map(keys.map((k, i) => [k, keys.length - i]));   // listed front first
  return zOrder;
}

/** look: { skin, face, hair, items: [ids] }. Draws on `canvas`, the feet at its bottom middle. */
export async function drawAvatar(canvas, look) {
  // (an older drawing still loading when a newer one starts is dropped: it would paint over the newer look)
  const mine = (drawing.get(canvas) || 0) + 1;
  drawing.set(canvas, mine);
  const z = await zmap();
  const skin = Number(look.skin) || 0;
  const items = (look.items || []).map(Number).filter((id) => folderOf(id));
  const weapon = items.find((id) => Math.floor(id / 10000) >= 130);
  const wjson = weapon ? await getJson(`Character/Weapon/${pad8(weapon)}.img.json`) : null;
  const pose = Number(wjson?.info?.stand) === 2 ? 'stand2' : 'stand1';
  const parts = [];
  const add = async (path, node, base) => {
    if (!node) return;
    for (const [name, raw] of Object.entries(node)) {
      if (name.startsWith('_') || !raw || typeof raw !== 'object') continue;
      const p = resolve(await path, base, raw);
      if (p && p._canvas) parts.push({ name, ...p });
    }
  };
  const body = await getJson(`Character/${pad8(2000 + skin)}.img.json`);
  const head = await getJson(`Character/${pad8(12000 + skin)}.img.json`);
  await add(body, at(body, [pose, '0']), [pose, '0']);
  await add(head, at(head, [pose, '0']), [pose, '0']);
  if (look.face) { const f = await getJson(`Character/Face/${pad8(look.face)}.img.json`); await add(f, f?.default, ['default']); }
  const capped = items.some((id) => Math.floor(id / 10000) === 100);
  if (look.hair) {
    const h = await getJson(`Character/Hair/${pad8(look.hair)}.img.json`);
    const node = h?.default ? Object.fromEntries(Object.entries(h.default).filter(([k]) => !(capped && k === 'hairOverHead'))) : null;
    await add(h, node, ['default']);
  }
  for (const id of items) {
    const j = id === weapon ? wjson : await getJson(`Character/${folderOf(id)}/${pad8(id)}.img.json`);
    await add(j, at(j, [pose, '0']), [pose, '0']);
  }
  // place each part by an anchor already known, the body's navel at 0,0
  const anchors = { navel: [0, 0] };
  const placed = [];
  let left = parts.slice(), guard = 0;
  while (left.length && guard++ < 10) {
    const next = [];
    for (const p of left) {
      const map = p.map || {};
      const key = Object.keys(map).find((k) => anchors[k]);
      if (!key && Object.keys(map).length) { next.push(p); continue; }
      const pos = key ? [anchors[key][0] - map[key][0], anchors[key][1] - map[key][1]] : [0, 0];
      for (const [k, v] of Object.entries(map)) if (!anchors[k]) anchors[k] = [pos[0] + v[0], pos[1] + v[1]];
      placed.push({ ...p, x: pos[0] - (p.origin?.[0] || 0), y: pos[1] - (p.origin?.[1] || 0) });
    }
    if (next.length === left.length) break;
    left = next;
  }
  placed.sort((a, b) => (z.get(a.z) || 0) - (z.get(b.z) || 0));
  const pics = await Promise.all(placed.map((p) => getImage(p._canvas)));
  if (drawing.get(canvas) !== mine) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;
  const scale = canvas.width >= 120 ? 2 : 1;
  // the feet: the body's lowest point
  const bodyPart = placed.find((p) => p.name === 'body');
  const feet = bodyPart ? bodyPart.y + (bodyPart._h || 31) : 10;
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height - 6);
  ctx.scale(scale, scale);
  placed.forEach((p, i) => { if (pics[i]) ctx.drawImage(pics[i], Math.round(p.x), Math.round(p.y - feet)); });
  ctx.restore();
}
