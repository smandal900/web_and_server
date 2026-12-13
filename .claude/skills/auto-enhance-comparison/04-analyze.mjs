// Step 4: compare original / Google "AI enhance" / our "Auto enhance" for every photo.
// usage: node 04-analyze.mjs [outDir]      (default: ./out next to this file)
// Reads  <out>/google/<i>_a.png _b.png   (before, Google AI enhance)
//        <out>/app/<i>_a.png _b.png      (before, our Auto enhance)   [optional]
// Writes <out>/report.csv and prints the average change each one makes.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
// find the repo root (the folder that has server/package.json) so this works wherever the skill folder sits
let root = here;
while (!fs.existsSync(path.join(root, 'server', 'package.json'))) { const up = path.dirname(root); if (up === root) throw new Error('server/package.json not found above ' + here); root = up; }
const require = createRequire(path.join(root, 'server', 'package.json'));
const sharp = require('sharp');   // reuse the server's copy
const out = process.argv[2] || path.join(here, 'out');

// Where the photo is on each screenshot (the rest is app chrome). Measured on 1080x2400.
const WINDOW = {
  google: { left: 110, top: 630, width: 860, height: 1170 },
  app: { left: 0, top: 380, width: 1080, height: 1410 },
};

// crop to the non-black picture inside the window
async function picture(file, win) {
  const { data, info } = await sharp(file).removeAlpha().extract(win).raw().toBuffer({ resolveWithObject: true });
  const lum = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  const rows = [], cols = [];
  for (let y = 0; y < info.height; y += 2) { let s = 0; for (let x = 0; x < info.width; x += 4) s += lum((y * info.width + x) * 3); rows.push(s / (info.width / 4) > 14); }
  for (let x = 0; x < info.width; x += 2) { let s = 0; for (let y = 0; y < info.height; y += 4) s += lum((y * info.width + x) * 3); cols.push(s / (info.height / 4) > 14); }
  const first = (a) => a.indexOf(true) * 2, last = (a) => (a.lastIndexOf(true) + 1) * 2;
  const top = first(rows), bottom = last(rows), left = first(cols), right = last(cols);
  if (right - left < 100 || bottom - top < 100) return null;
  const inset = 8;
  return { ...win, left: win.left + left + inset, top: win.top + top + inset, width: right - left - 2 * inset, height: bottom - top - 2 * inset, file };
}

async function metrics(p) {
  const img = sharp(p.file).removeAlpha().extract({ left: p.left, top: p.top, width: p.width, height: p.height }).resize({ width: 300 });
  const { data, info } = await img.clone().raw().toBuffer({ resolveWithObject: true });
  const blur = await img.clone().greyscale().blur(6).raw().toBuffer();
  const n = info.width * info.height, L = new Float32Array(n);
  let sat = 0, lc = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const R = data[i * 3], G = data[i * 3 + 1], B = data[i * 3 + 2];
    L[i] = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    sat += mx ? (mx - mn) / mx : 0; lc += Math.abs(L[i] - blur[i]); r += R; g += G; b += B;
  }
  const s = [...L].sort((x, y) => x - y), q = (f) => s[Math.floor(f * (n - 1))];
  return { p05: q(0.05), median: q(0.5), p95: q(0.95), sat: sat / n, lc: lc / n, r: r / n, g: g / n, b: b / n };
}

async function thumb(p) {
  return sharp(p.file).removeAlpha().extract({ left: p.left, top: p.top, width: p.width, height: p.height }).resize(48, 64, { fit: 'fill' }).greyscale().raw().toBuffer();
}
function corr(a, b) {
  const n = a.length; let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return sab / Math.sqrt(saa * sbb || 1);
}

const ids = fs.readdirSync(path.join(out, 'google')).filter(f => f.endsWith('_b.png')).map(f => f.split('_')[0]).sort();
const rows = [];
for (const id of ids) {
  const gA = await picture(`${out}/google/${id}_a.png`, WINDOW.google), gB = await picture(`${out}/google/${id}_b.png`, WINDOW.google);
  if (!gA || !gB) continue;
  const o = await metrics(gA), g = await metrics(gB);
  const row = { id, o, g, ours: null, sameCheck: null };
  const aa = `${out}/app/${id}_a.png`, ab = `${out}/app/${id}_b.png`;
  if (fs.existsSync(ab) && fs.existsSync(aa)) {
    const pA = await picture(aa, WINDOW.app), pB = await picture(ab, WINDOW.app);
    if (pA && pB) { row.sameCheck = corr(await thumb(gA), await thumb(pA)); row.ours = await metrics(pB); }
  }
  rows.push(row);
}

const f = (x) => (x === null || x === undefined ? '' : (+x).toFixed(3));
const header = 'id,o_p05,o_med,o_p95,o_sat,o_lc,g_p05,g_med,g_p95,g_sat,g_lc,u_p05,u_med,u_p95,u_sat,u_lc,same_photo_corr';
const csv = rows.map(r => [r.id, ...['p05', 'median', 'p95', 'sat', 'lc'].map(k => f(r.o[k])), ...['p05', 'median', 'p95', 'sat', 'lc'].map(k => f(r.g[k])),
  ...['p05', 'median', 'p95', 'sat', 'lc'].map(k => f(r.ours?.[k])), f(r.sameCheck)].join(','));
fs.writeFileSync(`${out}/report.csv`, [header, ...csv].join('\n') + '\n');

const avg = (xs) => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN;
const usable = rows.filter(r => r.ours && r.sameCheck > 0.8);
console.log(`photos with Google before/after: ${rows.length}`);
console.log(`photos also done in our app: ${rows.filter(r => r.ours).length} (same photo confirmed: ${usable.length})`);
const show = (label, list, pick) => {
  const d = (k) => avg(list.map(r => pick(r)[k] - r.o[k])).toFixed(2);
  console.log(`${label.padEnd(22)} median ${d('median').padStart(7)} | p05 ${d('p05').padStart(7)} | p95 ${d('p95').padStart(7)} | saturation ${(avg(list.map(r => pick(r).sat - r.o.sat))).toFixed(3).padStart(7)} | local contrast ${d('lc').padStart(7)}`);
};
show('Google AI enhance', rows, r => r.g);
if (usable.length) {
  show('Google (same photos)', usable, r => r.g);
  show('Our Auto enhance', usable, r => r.ours);
}
console.log(`report: ${out}/report.csv`);
