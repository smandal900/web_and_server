// usage: node make-list.mjs <outDir> <count> <gapSeconds> <cameraPrefix>
// Reads <outDir>/mediastore.txt and writes <outDir>/list.txt with one line per item walked:
//   <index> <I|S|V> <file name>      I = photo to compare, S = skipped (similar), V = video
import fs from 'node:fs';
const [out, count, gap, prefix] = process.argv.slice(2);
const rows = fs.readFileSync(`${out}/mediastore.txt`, 'utf8').replace(/\r/g, '').split('\n')
  .filter(l => l.startsWith('Row:'))
  .map(l => l.match(/_display_name=(.*?), media_type=(\d), datetaken=(\d+), relative_path=(.*)$/))
  .filter(Boolean)
  .map(m => ({ name: m[1], type: +m[2], t: +m[3], path: m[4] }))
  .filter(r => r.path.startsWith(prefix));
let kept = 0, similar = 0, videos = 0, last = null;
const lines = [];
for (let i = 0; i < rows.length && kept < +count; i++) {
  const r = rows[i];
  let t;
  if (r.type === 3) { t = 'V'; videos++; }
  else if (last !== null && Math.abs(last - r.t) < +gap * 1000) { t = 'S'; similar++; }
  else { t = 'I'; kept++; last = r.t; }
  lines.push(`${String(i).padStart(4, '0')} ${t} ${r.name}`);
}
fs.writeFileSync(`${out}/list.txt`, lines.join('\n') + '\n');
console.log(`camera items on phone: ${rows.length}`);
console.log(`walked ${lines.length} items -> ${kept} photos to compare, ${similar} similar skipped, ${videos} videos skipped`);
if (kept < +count) console.log(`only ${kept} distinct photos available`);
