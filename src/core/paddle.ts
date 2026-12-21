/**
 * Второй движок OCR — PaddleOCR PP-OCRv5 (поиск строк + кириллическая модель чтения).
 * Включается, только если с Tesseract накладная не сошлась (см. recognizeWithBackup в pipeline.ts).
 * Здесь вся подготовка и расшифровка без DOM; сами модели считает переданная функция,
 * поэтому код одинаков для браузера (paddle.worker.ts) и Node (scripts/ocr-cli.ts).
 */
import type { Gray } from './image';
import type { BBox, OcrLine, OcrWord } from './ocrTypes';

/** Прогон модели: вход [N, 3, H, W], выход — массив и его размеры */
export type RunModel = (input: Float32Array, dims: [number, number, number, number]) => Promise<{ data: Float32Array; dims: readonly number[] }>;

export interface PaddleModels {
  det: RunModel;
  rec: RunModel;
  /** Символы модели чтения по порядку, без «пустого» и пробела */
  dict: string[];
  /** Сколько пачек строк можно читать одновременно */
  parallel?: number;
}

/** Большая сторона картинки для поиска строк: меньше — теряется мелкий текст, больше — тяжело для телефона */
const DET_SIDE = 1920;
const REC_H = 48;
const REC_MAX_W = 3200;
const BATCH = 8;

/** Вырезает прямоугольник и приводит к размеру W×H: усреднение при уменьшении, билинейно при увеличении */
function resize(g: Gray, b: BBox, W: number, H: number): Float32Array {
  const out = new Float32Array(W * H);
  const sx = (b.x1 - b.x0) / W, sy = (b.y1 - b.y0) / H;
  const at = (x: number, y: number) => g.d[Math.min(g.h - 1, Math.max(0, y)) * g.w + Math.min(g.w - 1, Math.max(0, x))];
  const nx = Math.max(1, Math.ceil(sx)), ny = Math.max(1, Math.ceil(sy));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const fx = b.x0 + (x + (i + 0.5) / nx) * sx - 0.5, fy = b.y0 + (y + (j + 0.5) / ny) * sy - 0.5;
          const ix = Math.floor(fx), iy = Math.floor(fy), kx = fx - ix, ky = fy - iy;
          s += (at(ix, iy) * (1 - kx) + at(ix + 1, iy) * kx) * (1 - ky) + (at(ix, iy + 1) * (1 - kx) + at(ix + 1, iy + 1) * kx) * ky;
        }
      }
      out[y * W + x] = s / (nx * ny);
    }
  }
  return out;
}

/** Прямоугольники строк текста (лист уже выровнен предобработкой, наклонные рамки не нужны) */
async function detect(g: Gray, run: RunModel): Promise<BBox[]> {
  const k = Math.min(1, DET_SIDE / Math.max(g.w, g.h));
  const W = Math.max(32, Math.round((g.w * k) / 32) * 32), H = Math.max(32, Math.round((g.h * k) / 32) * 32);
  const n = W * H;
  const r = resize(g, { x0: 0, y0: 0, x1: g.w, y1: g.h }, W, H);
  const t = new Float32Array(3 * n);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let c = 0; c < 3; c++) for (let i = 0; i < n; i++) t[c * n + i] = (r[i] / 255 - mean[c]) / std[c];
  const { data: p } = await run(t, [1, 3, H, W]);

  const seen = new Uint8Array(n), stack = new Int32Array(n);
  const boxes: BBox[] = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || p[i] <= 0.3) continue;
    let sp = 0, area = 0, sum = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
    stack[sp++] = i;
    seen[i] = 1;
    while (sp) {
      const q = stack[--sp], x = q % W, y = (q / W) | 0;
      area++;
      sum += p[q];
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let Y = Math.max(0, y - 1); Y <= Math.min(H - 1, y + 1); Y++) {
        for (let X = Math.max(0, x - 1); X <= Math.min(W - 1, x + 1); X++) {
          const z = Y * W + X;
          if (!seen[z] && p[z] > 0.3) { seen[z] = 1; stack[sp++] = z; }
        }
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (sum / area < 0.6 || w < 3 || h < 3) continue;
    // модель выдаёт «сердцевину» строки — расширяем до полной высоты букв
    const e = (w * h * 1.5) / (2 * (w + h)), kx = g.w / W, ky = g.h / H;
    boxes.push({
      x0: Math.max(0, (x0 - e) * kx), y0: Math.max(0, (y0 - e) * ky),
      x1: Math.min(g.w, (x1 + 1 + e) * kx), y1: Math.min(g.h, (y1 + 1 + e) * ky),
    });
  }
  return boxes;
}

const LAT = 'ABCEHKMOPTXaceopxyu', CYR = 'АВСЕНКМОРТХасеорхуи';
/** Модель путает похожие буквы двух алфавитов: «WT» вместо «шт», латинская «o» внутри русского слова */
export function fixLookalikes(w: string): string {
  if (/^[wW][a-zA-Zа-я!][.,]?$/.test(w)) return 'шт';
  const cyr = (w.match(/[А-Яа-яЁё]/g) ?? []).length, lat = (w.match(/[A-Za-z]/g) ?? []).length;
  return cyr && lat && cyr >= lat ? w.replace(/[A-Za-z]/g, (x) => (LAT.includes(x) ? CYR[LAT.indexOf(x)] : x)) : w;
}

export interface CharAt { c: string; /** центр символа по горизонтали */ x: number; p: number }

/** Делит прочитанную строку на слова: по пробелам, по большим просветам (соседние столбцы) и «4шт» → «4», «шт» */
export function splitWords(chars: CharAt[], box: BBox): OcrWord[] {
  const h = box.y1 - box.y0;
  const words: OcrWord[] = [];
  const push = (cs: CharAt[]) => {
    if (!cs.length) return;
    const text = cs.map((c) => c.c).join('');
    const glued = text.match(/^(\d+)(?:[wW][a-zA-Zа-я!][.,]?|шт[.,]?)$/);
    if (glued) {
      push(cs.slice(0, glued[1].length));
      push(cs.slice(glued[1].length));
      return;
    }
    words.push({
      text: fixLookalikes(text),
      conf: Math.round((100 * cs.reduce((a, c) => a + c.p, 0)) / cs.length),
      x0: Math.max(box.x0, cs[0].x - h * 0.22), x1: Math.min(box.x1, cs[cs.length - 1].x + h * 0.22),
      y0: box.y0 + h * 0.15, y1: box.y1 - h * 0.15,
    });
  };
  let cur: CharAt[] = [];
  for (const c of chars) {
    if (c.c === ' ' || (cur.length && c.x - cur[cur.length - 1].x > h * 1.1)) { push(cur); cur = []; }
    if (c.c !== ' ') cur.push(c);
  }
  push(cur);
  return words;
}

/** Собирает слова в строки страницы по высоте */
export function wordsToLines(words: OcrWord[]): OcrLine[] {
  const rows: OcrWord[][] = [];
  const cy = (w: BBox) => (w.y0 + w.y1) / 2;
  for (const w of [...words].sort((a, b) => cy(a) - cy(b))) {
    const row = rows.slice(-4).find((r) => {
      const l = r[r.length - 1];
      return Math.abs(cy(l) - cy(w)) < Math.min(l.y1 - l.y0, w.y1 - w.y0) * 0.5;
    });
    if (row) row.push(w); else rows.push([w]);
  }
  return rows.map((r) => {
    r.sort((a, b) => a.x0 - b.x0);
    return {
      text: r.map((w) => w.text).join(' '),
      conf: Math.round(r.reduce((a, w) => a + w.conf, 0) / r.length),
      x0: r[0].x0, x1: Math.max(...r.map((w) => w.x1)),
      y0: Math.min(...r.map((w) => w.y0)), y1: Math.max(...r.map((w) => w.y1)),
      words: r,
    };
  });
}

/** Распознаёт картинку; whitelist — оставить только эти символы (столбцы чисел) */
export async function paddleRecognize(g: Gray, models: PaddleModels, whitelist?: string): Promise<OcrLine[]> {
  const chars = ['', ...models.dict, ' '];
  const allowed = whitelist ? chars.map((c, i) => i === 0 || whitelist.includes(c)) : null;
  const items = (await detect(g, models.det))
    .map((box) => ({ box, w: Math.min(REC_MAX_W, Math.max(16, Math.ceil((REC_H * (box.x1 - box.x0)) / (box.y1 - box.y0)))) }))
    .sort((a, b) => a.w - b.w); // похожие по длине строки — в одну пачку
  const found: OcrWord[][] = [];
  const readBatch = async (s: number) => {
    const batch = items.slice(s, s + BATCH);
    const words: OcrWord[] = (found[s / BATCH] = []);
    const W = Math.max(REC_H, ...batch.map((b) => b.w)), n = REC_H * W;
    const t = new Float32Array(batch.length * 3 * n);
    batch.forEach(({ box, w }, k) => {
      const r = resize(g, box, w, REC_H);
      for (let c = 0; c < 3; c++) for (let y = 0; y < REC_H; y++) for (let x = 0; x < w; x++) t[(k * 3 + c) * n + y * W + x] = r[y * w + x] / 127.5 - 1;
    });
    const { data, dims } = await models.rec(t, [batch.length, 3, REC_H, W]);
    const T = dims[1], C = dims[2];
    if (C !== chars.length) throw new Error(`PaddleOCR: в словаре ${chars.length} символов, модель ждёт ${C}`);
    batch.forEach(({ box, w }, k) => {
      const line: CharAt[] = [];
      let prev = 0;
      for (let i = 0; i < T; i++) {
        const o = (k * T + i) * C;
        let best = 0, p = -1;
        for (let c = 0; c < C; c++) if ((!allowed || allowed[c]) && data[o + c] > p) { p = data[o + c]; best = c; }
        if (best && best !== prev) line.push({ c: chars[best], x: box.x0 + (((i + 0.5) * W) / T / w) * (box.x1 - box.x0), p });
        prev = best;
      }
      words.push(...splitWords(line, box));
    });
  };
  // длинные строки — первыми, чтобы потоки закончили одновременно
  const queue: number[] = [];
  for (let s = 0; s < items.length; s += BATCH) queue.push(s);
  await Promise.all(Array.from({ length: models.parallel ?? 1 }, async () => {
    for (let s = queue.pop(); s !== undefined; s = queue.pop()) await readBatch(s);
  }));
  return wordsToLines(found.flat());
}
