/**
 * Обработка фото и чтение PaddleOCR на нарисованных картинках, без моделей: поворот, перекос, линии таблицы, цветные печати.
 *   npx tsx scripts/test-image.ts
 */
import { preprocess, rotate90, toGray, type Gray } from '../src/core/image';
import { paddleRecognize, type RunModel } from '../src/core/paddle';
import { cropGray, recognizePage, type Recognizer } from '../src/core/pipeline';
import type { OcrLine } from '../src/core/ocrTypes';

let fails = 0;
const check = (cond: boolean, msg: string) => { if (!cond) { fails++; console.log(`  FAIL: ${msg}`); } else console.log(`  ok: ${msg}`); };

const W = 1200, H = 900;
type RGB = [number, number, number];
/** Лист с «текстом» из букв-палочек (высота 20), линиями таблицы и тенью; deg — перекос */
function photo(deg = 0, stamp?: RGB) {
  const d = new Uint8ClampedArray(W * H * 4);
  const t = Math.tan((deg * Math.PI) / 180);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = y - (x - W / 2) * t; // строка, к которой относится точка
      const shade = 235 - (x / W) * 70;
      let c: RGB = [shade, shade, shade];
      const row = ((v % 60) + 60) % 60, inside = x > 100 && x < 1100 && v > 90 && v < 810;
      if (inside && row >= 20 && row < 40 && x % 16 < 10 && (x % 16 < 3 || x % 16 > 6 || row < 23 || row > 36) && x % 130 > 25) c = [30, 30, 30];
      if (inside && row < 2) c = [40, 40, 40];
      if (stamp && x > 500 && x < 700 && y > 820 && y < 860) c = stamp;
      d.set([...c, 255], (y * W + x) * 4);
    }
  }
  return d;
}
const dark = (g: Gray, x0 = 0, y0 = 0, x1 = 1, y1 = 1) => {
  let n = 0, all = 0;
  for (let y = Math.floor(y0 * g.h); y < y1 * g.h; y++) for (let x = Math.floor(x0 * g.w); x < x1 * g.w; x++) { all++; if (g.d[y * g.w + x] < 128) n++; }
  return n / all;
};
/** Насколько строки горизонтальны: у ровных строк есть полностью пустые ряды между ними */
const emptyRows = (g: Gray) => {
  let n = 0;
  for (let y = Math.floor(g.h * 0.2); y < g.h * 0.8; y++) { let b = 0; for (let x = 0; x < g.w; x++) if (g.d[y * g.w + x] < 128) b++; if (b < g.w * 0.005) n++; }
  return n / (g.h * 0.6);
};

console.log('Предобработка');
const straight = preprocess(photo(), W, H);
check(dark(straight.image) > 0.03 && dark(straight.image) < 0.4, 'текст остался, фон с тенью стал белым');
check(emptyRows(straight.image) > 0.3, 'линии таблицы убраны, между строками пусто');
check(Math.abs(straight.charHeight - 20) <= 6, `высота букв определена (${straight.charHeight})`);
const skewed = preprocess(photo(2), W, H);
check(emptyRows(skewed.image) > 0.2, `перекос 2° выровнен (${emptyRows(skewed.image).toFixed(2)})`);
const blue = toGray(photo(0, [70, 90, 220]), W, H), black = toGray(photo(0, [30, 30, 30]), W, H);
check(blue.d[840 * W + 600] > black.d[840 * W + 600] + 80, 'синяя печать светлеет, чёрный текст — нет');
const r = rotate90(photo(), W, H, true), b = rotate90(r.data, r.width, r.height, false);
check(r.width === H && r.height === W && Buffer.compare(Buffer.from(b.data), Buffer.from(photo())) === 0, 'поворот туда и обратно возвращает то же фото');
const blank = new Uint8ClampedArray(300 * 200 * 4).fill(255);
check(dark(preprocess(blank, 300, 200).image) < 0.01, 'пустой лист не ломает обработку');

console.log('Вырезка столбца');
const c = cropGray(straight.image, -50, -50, 100, 80, 12);
check(c.w === 124 && c.h === 104 && c.d[0] === 255, 'выход за край обрезается, вокруг белые поля');

console.log('Чтение PaddleOCR');
const g: Gray = { w: 320, h: 160, d: new Uint8ClampedArray(320 * 160).fill(255) };
/** Поиск строк: одна строка текста; чтение: «1», «1» (через пропуск), «А» */
const det: RunModel = async (_t, dims) => {
  const p = new Float32Array(dims[2] * dims[3]);
  for (let y = 60; y < 75; y++) for (let x = 40; x < 280; x++) p[y * dims[3] + x] = 0.9;
  return { data: p, dims: [1, 1, dims[2], dims[3]] };
};
const dict = ['1', 'А'];
const steps = [1, 1, 0, 1, 2];
const rec: RunModel = async (_t, dims) => {
  const out = new Float32Array(dims[0] * steps.length * 4);
  steps.forEach((s, i) => { out[i * 4 + s] = 0.9; out[i * 4 + 1] += 0.05; });
  return { data: out, dims: [1, steps.length, 4] };
};
const text = (l: OcrLine[]) => l.map((x) => x.text).join('/').replace(/\s/g, '');
const lines = await paddleRecognize(g, { dict, det, rec });
check(text(lines) === '11А', `повтор символа без пропуска схлопывается (${text(lines)})`);
check(lines[0].y0 < 75 && lines[0].y1 > 60 && lines[0].x1 <= 320, 'координаты строки — на картинке');
check(/^1+$/.test(text(await paddleRecognize(g, { dict, det, rec }, '0123456789'))), 'в столбце чисел буквы не выбираются');
check(await paddleRecognize(g, { dict: ['1'], det, rec }).then(() => false, () => true), 'словарь не от той модели — ошибка');
check((await paddleRecognize(g, { dict, det: async (_t, d) => ({ data: new Float32Array(d[2] * d[3]), dims: d }), rec })).length === 0, 'текста нет — пусто');

console.log('Фото снято боком и обрезанный край');
const word = (t: string, i: number) => ({ text: t, conf: 95, x0: i * 60, x1: i * 60 + 50, y0: 0, y1: 20 });
const good: OcrLine[] = [{ text: 'накладная', conf: 95, x0: 0, x1: 900, y0: 0, y1: 20, words: Array.from({ length: 14 }, (_, i) => word('накладная', i)) }];
const turned: Gray = { ...g, w: 160, h: 320 };
const side: Recognizer = async (img) => (img === turned ? good : []);
check((await recognizePage(g, {}, side, undefined, async (cw) => ({ image: cw ? g : turned, extra: {} }))).image === turned, 'берётся поворот, где читается текст');
let widerAsked = false;
await recognizePage(g, {}, async () => good, undefined, undefined, undefined, async () => { widerAsked = true; return null; });
check(widerAsked, 'итог не сошёлся — пробуем вернуть край листа');

console.log(fails ? `\nОшибок: ${fails}` : '\nОбработка фото: все проверки пройдены');
process.exit(fails ? 1 : 0);
