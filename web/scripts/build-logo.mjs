// Draws the app logo once and writes every file that shows it, so the web app and the Android app always match.
// Run with `npm run logo` (needs `npm ci` in ../server for sharp, which turns the drawing into the two PNG files).
//
// The logo: a camera lens that is also a landscape. An indigo tile (the app's primary colour), a white lens ring, and inside it a
// sunset sky with a sun and two ranges of mountains.
//
// Writes:
//   web/public/favicon.svg                  the tile; also what the <Logo> component shows
//   web/public/favicon-32.png               fallback for browsers without SVG favicons
//   web/public/apple-touch-icon.png         180 px, square (iOS rounds the corners itself)
//   mobile_android/.../drawable/ic_launcher_background.xml   adaptive launcher icon: the indigo gradient
//   mobile_android/.../drawable/ic_launcher_foreground.xml   adaptive launcher icon: the lens (inside the 66 dp safe zone)
//   mobile_android/.../drawable/ic_launcher_monochrome.xml   themed icon (Android 13+): one colour, the system tints it
//   mobile_android/.../drawable/app_logo_mark.xml            the tile again, for the login screen and the top bar
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const WEB_PUBLIC = here('../public/');
const ANDROID_DRAWABLE = here('../../mobile_android/app/src/main/res/drawable/');

// ---- the drawing, in a 512 x 512 box ----------------------------------------------------------------------------------------
const TILE = { radius: 116, from: '#6573EE', to: '#323C98' };
const RING = { cx: 256, cy: 256, r: 174, width: 24, color: '#FFFFFF' };
const LENS = { cx: 256, cy: 256, r: 146 }; // everything inside the ring is clipped to this circle
const SKY = { x: 100, y: 100, size: 312, stops: [['0', '#FFD37E'], ['0.55', '#FF9E66'], ['1', '#F2637F']] };
const SUN = { cx: 306, cy: 222, r: 36, color: '#FFF4CC' };
const BACK = { color: '#7C66DC', points: [[90, 338], [186, 262], [238, 306], [312, 244], [430, 350], [430, 430], [90, 430]] };
const FRONT = { color: '#303A9A', points: [[90, 392], [196, 314], [262, 372], [330, 322], [430, 400], [430, 430], [90, 430]] };
const MOUNTAIN_EDGE = 12; // the stroke that rounds the mountain tops
const SHINE = { from: [148, 226], to: [226, 148], r: 118, width: 12, alpha: 0.55 }; // the glass highlight

// ---- helpers ----------------------------------------------------------------------------------------------------------------
const n = (v) => String(Math.round(v * 1000) / 1000);
/** Maps a point of the 512 box into another box: `scale` and where the middle of the drawing lands. */
const mapper = (scale, centre) => ({ x: (v) => centre + (v - 256) * scale, len: (v) => v * scale });
const poly = (m, points) => `M${points.map(([x, y]) => `${n(m.x(x))},${n(m.x(y))}`).join(' L')} Z`;
const circle = (m, cx, cy, r) => `M${n(m.x(cx - r))},${n(m.x(cy))} A${n(m.len(r))},${n(m.len(r))} 0 1,0 ${n(m.x(cx + r))},${n(m.x(cy))} A${n(m.len(r))},${n(m.len(r))} 0 1,0 ${n(m.x(cx - r))},${n(m.x(cy))} Z`;
const shine = (m) => `M${n(m.x(SHINE.from[0]))},${n(m.x(SHINE.from[1]))} A${n(m.len(SHINE.r))},${n(m.len(SHINE.r))} 0 0,1 ${n(m.x(SHINE.to[0]))},${n(m.x(SHINE.to[1]))}`;

// ---- SVG --------------------------------------------------------------------------------------------------------------------
function svg({ radius = TILE.radius } = {}) {
  const m = mapper(1, 256);
  const points = (p) => p.map(([x, y]) => `${x} ${y}`).join(' L');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${TILE.from}"/>
      <stop offset="1" stop-color="${TILE.to}"/>
    </linearGradient>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
${SKY.stops.map(([o, c]) => `      <stop offset="${o}" stop-color="${c}"/>`).join('\n')}
    </linearGradient>
    <clipPath id="lens"><circle cx="${LENS.cx}" cy="${LENS.cy}" r="${LENS.r}"/></clipPath>
  </defs>
  <rect width="512" height="512" rx="${radius}" fill="url(#tile)"/>
  <circle cx="${RING.cx}" cy="${RING.cy}" r="${RING.r}" fill="none" stroke="${RING.color}" stroke-width="${RING.width}"/>
  <g clip-path="url(#lens)">
    <rect x="${SKY.x}" y="${SKY.y}" width="${SKY.size}" height="${SKY.size}" fill="url(#sky)"/>
    <circle cx="${SUN.cx}" cy="${SUN.cy}" r="${SUN.r}" fill="${SUN.color}"/>
    <path d="M${points(BACK.points)} Z" fill="${BACK.color}" stroke="${BACK.color}" stroke-width="${MOUNTAIN_EDGE}" stroke-linejoin="round"/>
    <path d="M${points(FRONT.points)} Z" fill="${FRONT.color}" stroke="${FRONT.color}" stroke-width="${MOUNTAIN_EDGE}" stroke-linejoin="round"/>
  </g>
  <path d="M${SHINE.from[0]} ${SHINE.from[1]} A${SHINE.r} ${SHINE.r} 0 0 1 ${SHINE.to[0]} ${SHINE.to[1]}" fill="none" stroke="#FFFFFF" stroke-opacity="${SHINE.alpha}" stroke-width="${SHINE.width}" stroke-linecap="round"/>
</svg>
`;
}

// ---- Android vector drawables -----------------------------------------------------------------------------------------------
const gradient = (type, x0, y0, x1, y1, stops) =>
  `      <aapt:attr name="android:fillColor">
        <gradient android:type="${type}" android:startX="${n(x0)}" android:startY="${n(y0)}" android:endX="${n(x1)}" android:endY="${n(y1)}">
${stops.map(([o, c]) => `          <item android:offset="${o}" android:color="${c}" />`).join('\n')}
        </gradient>
      </aapt:attr>`;
const vectorPath = (attrs, inner = '') => `    <path\n${Object.entries(attrs).map(([k, v]) => `        android:${k}="${v}"`).join('\n')}${inner ? `>\n${inner}\n    </path>` : ' />'}`;
const vector = (size, viewport, body) => `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by web/scripts/build-logo.mjs (npm run logo in web/). Change the drawing there, not here. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="${size}dp"
    android:height="${size}dp"
    android:viewportWidth="${viewport}"
    android:viewportHeight="${viewport}">
${body}
</vector>
`;
const lensGroup = (m, parts) => `    <group>
        <clip-path android:pathData="${circle(m, LENS.cx, LENS.cy, LENS.r)}" />
${parts.join('\n')}
    </group>`;
const ring = (m) => vectorPath({ pathData: circle(m, RING.cx, RING.cy, RING.r), strokeColor: RING.color, strokeWidth: n(m.len(RING.width)) });
const mountains = (m) => [BACK, FRONT].map((r) => vectorPath({ pathData: poly(m, r.points), fillColor: r.color, strokeColor: r.color, strokeWidth: n(m.len(MOUNTAIN_EDGE)), strokeLineJoin: 'round' }));
const sky = (m) => vectorPath({ pathData: poly(m, [[SKY.x, SKY.y], [SKY.x + SKY.size, SKY.y], [SKY.x + SKY.size, SKY.y + SKY.size], [SKY.x, SKY.y + SKY.size]]) }, gradient('linear', m.x(0), m.x(SKY.y), m.x(0), m.x(SKY.y + SKY.size), SKY.stops));
const sun = (m) => vectorPath({ pathData: circle(m, SUN.cx, SUN.cy, SUN.r), fillColor: SUN.color });
const glass = (m) => vectorPath({ pathData: shine(m), strokeColor: '#FFFFFF', strokeAlpha: SHINE.alpha, strokeWidth: n(m.len(SHINE.width)), strokeLineCap: 'round' });
const rounded = (r) => `M${r},0 H${512 - r} A${r},${r} 0 0,1 512,${r} V${512 - r} A${r},${r} 0 0,1 ${512 - r},512 H${r} A${r},${r} 0 0,1 0,${512 - r} V${r} A${r},${r} 0 0,1 ${r},0 Z`;

const full = mapper(1, 256);
const launcher = mapper(1 / 6, 54); // the lens, 62 dp wide, in the middle of the 108 dp icon (the visible part is 66 dp)

const files = {
  [`${ANDROID_DRAWABLE}app_logo_mark.xml`]: vector(96, 512, [
    vectorPath({ pathData: rounded(TILE.radius) }, gradient('linear', 0, 0, 512, 512, [['0', TILE.from], ['1', TILE.to]])),
    ring(full),
    lensGroup(full, [sky(full), sun(full), ...mountains(full)]),
    glass(full),
  ].join('\n')),
  [`${ANDROID_DRAWABLE}ic_launcher_background.xml`]: vector(108, 108, vectorPath({ pathData: 'M0,0 H108 V108 H0 Z' }, gradient('linear', 0, 0, 108, 108, [['0', TILE.from], ['1', TILE.to]]))),
  [`${ANDROID_DRAWABLE}ic_launcher_foreground.xml`]: vector(108, 108, [
    ring(launcher),
    lensGroup(launcher, [sky(launcher), sun(launcher), ...mountains(launcher)]),
    glass(launcher),
  ].join('\n')),
  [`${ANDROID_DRAWABLE}ic_launcher_monochrome.xml`]: vector(108, 108, [
    vectorPath({ pathData: circle(launcher, RING.cx, RING.cy, RING.r), strokeColor: '#FF000000', strokeWidth: n(launcher.len(RING.width)) }),
    lensGroup(launcher, [
      vectorPath({ pathData: circle(launcher, SUN.cx, SUN.cy, SUN.r), fillColor: '#FF000000' }),
      vectorPath({ pathData: poly(launcher, BACK.points), fillColor: '#FF000000', strokeColor: '#FF000000', strokeWidth: n(launcher.len(MOUNTAIN_EDGE)), strokeLineJoin: 'round' }),
    ]),
  ].join('\n')),
  [`${WEB_PUBLIC}favicon.svg`]: svg(),
};

mkdirSync(ANDROID_DRAWABLE, { recursive: true });
for (const [path, text] of Object.entries(files)) writeFileSync(path, text.replace(/\r?\n/g, '\r\n'));

// ---- PNGs for browsers that cannot use the SVG ------------------------------------------------------------------------------
const sharp = createRequire(new URL('../../server/package.json', import.meta.url))('sharp');
const png = (text, size, path) => sharp(Buffer.from(text), { density: Math.ceil((72 * size * 4) / 512) }).resize(size, size).png({ compressionLevel: 9 }).toFile(path);
await png(svg(), 32, `${WEB_PUBLIC}favicon-32.png`);
await png(svg({ radius: 0 }), 180, `${WEB_PUBLIC}apple-touch-icon.png`);

console.log(`wrote ${Object.keys(files).length} files and 2 PNGs`);
