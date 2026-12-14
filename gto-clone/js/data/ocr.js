// Reading the text written on a chart screenshot (its title "CO open 20bb",
// its legend "Raise / Fold / ..."), in the browser with Tesseract.js. The
// image never leaves the computer; the engine and its English data (about
// 5 MB) download once, on first use.
import { colorBoxes, seatRings } from './chart-image.js';

const SCRIPT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
let worker = null;
let queue = Promise.resolve(); // one image at a time: the reads change the worker's settings

function loadScript() {
  if (window.Tesseract) return Promise.resolve();
  return new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = SCRIPT; s.async = true;
    s.onload = ok; s.onerror = () => ko(new Error('moteur de lecture indisponible (hors ligne ?)'));
    document.head.append(s);
  });
}

function getWorker() {
  worker ||= loadScript().then(() => window.Tesseract.createWorker('eng')).catch((e) => { worker = null; throw e; });
  return worker;
}

function canvasOf(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(img, 0, 0);
  return c;
}

const wordsOf = (data, k, dx = 0, dy = 0) => (data.words?.length ? data.words : (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words))))
  .filter((wd) => wd.confidence > 15)
  .map((wd) => ({ text: wd.text, conf: wd.confidence, line: wd.line?.text, x0: dx + wd.bbox.x0 / k, y0: dy + wd.bbox.y0 / k, x1: dx + wd.bbox.x1 / k, y1: dy + wd.bbox.y1 / k }));

// The text of an ImageData: { text, words: [{ text, x0, y0, x1, y1, rgb? }] }
// in the ImageData's pixels. The chart's grid is hidden (its 169 hand names
// would only add noise); words written inside a colored box carry its rgb.
export function readText(img, rect) {
  const job = queue.then(() => read(img, rect));
  queue = job.catch(() => {});
  return job;
}

async function read(img, rect) {
  const w = await getWorker();
  await w.setParameters({ tessedit_pageseg_mode: '3' });
  // 1. The whole image, enlarged, gray, dark text on light, grid hidden.
  //    Read twice: as it is (the title), then with the solid blocks erased
  //    (a legend swatch next to a word gets read as a letter: '"Fold').
  const k = Math.max(1, Math.min(3, 1600 / Math.max(img.width, img.height)));
  const d = img.data; // the corner color: the background
  const blocks = colorBoxes(img, rect, { any: true });
  const page = async (erase) => {
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvasOf(img), 0, 0, c.width, c.height);
    ctx.fillStyle = `rgb(${d[0]},${d[1]},${d[2]})`;
    if (rect) ctx.fillRect(rect.x0 * k - 2, rect.y0 * k - 2, (rect.x1 - rect.x0) * k + 4, (rect.y1 - rect.y0) * k + 4);
    if (erase) for (const b of blocks) ctx.fillRect(b.x0 * k - 1, b.y0 * k - 1, (b.x1 - b.x0) * k + 2, (b.y1 - b.y0) * k + 2);
    const px = ctx.getImageData(0, 0, c.width, c.height), p = px.data;
    const dark = (p[0] + p[1] + p[2]) / 3 < 128;
    for (let i = 0; i < p.length; i += 4) {
      const g = 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
      p[i] = p[i + 1] = p[i + 2] = dark ? 255 - g : g;
    }
    ctx.putImageData(px, 0, 0);
    const { data } = await w.recognize(c, {}, { text: true, blocks: true });
    return { text: data.text || '', words: wordsOf(data, k) };
  };
  const overlaps = (u, v) => u.x0 < v.x1 && v.x0 < u.x1 && u.y0 < v.y1 && v.y0 < u.y1;
  const a = await page(false);
  let { text } = a;
  const words = a.words;
  if (blocks.length) {
    const b = await page(true);
    // A first-read word that runs over a swatch is garbled ('"Fold', '3bet'
    // read 'Bet'): the second read's words replace it. Words the first read
    // missed are added.
    const onBlock = (wd) => blocks.some((bl) => overlaps(wd, bl));
    for (let i = words.length - 1; i >= 0; i--) {
      if (onBlock(words[i]) && b.words.some((wb) => overlaps(words[i], wb))) words.splice(i, 1);
    }
    for (const wb of b.words) if (!words.some((wa) => overlaps(wa, wb))) words.push(wb);
  }

  // 2. Each colored box outside the grid (a legend button, a title banner),
  // read on its own: its color turned white, the text dark in proportion to
  // how far it is from that color (soft edges read better than hard ones).
  // The box's own border (3px) is left out.
  await w.setParameters({ tessedit_pageseg_mode: '7' }); // one line of text
  const src = canvasOf(img);
  for (const b of colorBoxes(img, rect).slice(0, 16)) {
    const kk = Math.max(2, 64 / (b.y1 - b.y0)), ins = 3;
    const bw = b.x1 - b.x0 - 2 * ins, bh = b.y1 - b.y0 - 2 * ins;
    const bc = document.createElement('canvas');
    bc.width = Math.round((bw + 16) * kk); bc.height = Math.round((bh + 16) * kk);
    const bx = bc.getContext('2d');
    bx.fillStyle = '#fff'; bx.fillRect(0, 0, bc.width, bc.height);
    bx.imageSmoothingQuality = 'high';
    bx.drawImage(src, b.x0 + ins, b.y0 + ins, bw, bh, 8 * kk, 8 * kk, bw * kk, bh * kk);
    const bp = bx.getImageData(0, 0, bc.width, bc.height), q = bp.data;
    for (let i = 0; i < q.length; i += 4) {
      const d = Math.hypot(q[i] - b.rgb[0], q[i + 1] - b.rgb[1], q[i + 2] - b.rgb[2]);
      q[i] = q[i + 1] = q[i + 2] = 255 - Math.min(255, d * 2);
    }
    bx.putImageData(bp, 0, 0);
    // The margin around the box stays white.
    bx.fillStyle = '#fff';
    bx.fillRect(0, 0, bc.width, 8 * kk); bx.fillRect(0, bc.height - 8 * kk, bc.width, 8 * kk);
    bx.fillRect(0, 0, 8 * kk, bc.height); bx.fillRect(bc.width - 8 * kk, 0, 8 * kk, bc.height);
    const r = await w.recognize(bc, {}, { text: true, blocks: true });
    const inBox = wordsOf(r.data, kk, b.x0 + ins - 8, b.y0 + ins - 8).map((wd) => ({ ...wd, rgb: b.rgb, line: r.data.text }));
    if (inBox.length) { words.push(...inBox); text += '\n' + r.data.text; }
  }
  // 3. A table with seats ringed in color (hero green, villain blue): the
  // seat's name written inside the ring, read on its own (one line, light
  // on dark turned dark on white, enlarged). Word: { text, ring: role }.
  await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: 'LJHCOBTNSU' });
  for (const ring of seatRings(img, rect).slice(0, 4)) {
    const R = (ring.x1 - ring.x0) / 2, cx = (ring.x0 + ring.x1) / 2, cy = (ring.y0 + ring.y1) / 2;
    const s = 0.62 * R, kk = Math.max(3, 120 / s);
    const rc = document.createElement('canvas');
    rc.width = Math.round(2 * s * kk + 40); rc.height = Math.round(2 * s * kk + 40);
    const rx = rc.getContext('2d');
    rx.imageSmoothingQuality = 'high';
    rx.drawImage(src, cx - s, cy - s, 2 * s, 2 * s, 20, 20, 2 * s * kk, 2 * s * kk);
    const rp = rx.getImageData(0, 0, rc.width, rc.height), q = rp.data;
    for (let i = 0; i < q.length; i += 4) {
      const inside = (i / 4) % rc.width >= 20 && (i / 4) % rc.width < rc.width - 20 && (i / 4 / rc.width) >= 20 && (i / 4 / rc.width) < rc.height - 20;
      const v = inside ? Math.max(q[i], q[i + 1], q[i + 2]) : 0; // light text, any color
      q[i] = q[i + 1] = q[i + 2] = 255 - Math.min(255, Math.max(0, (v - 70) * 2));
    }
    rx.putImageData(rp, 0, 0);
    const r = await w.recognize(rc, {}, { text: true });
    const label = (r.data.text || '').replace(/\s+/g, '');
    if (label) words.push({ text: label, ring: ring.role, x0: ring.x0, y0: ring.y0, x1: ring.x1, y1: ring.y1 });
  }
  await w.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' });
  return { text, words };
}
