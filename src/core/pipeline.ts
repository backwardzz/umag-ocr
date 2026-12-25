/**
 * Общий конвейер распознавания (браузер и Node отличаются только функцией OCR):
 *  1. OCR всей страницы -> определение формата и примерной структуры таблицы.
 *  2. Для таблиц: повторный OCR каждого столбца чисел узкой полосой с фильтром
 *     «только цифры». Так Tesseract не путает цифры с буквами и не смешивает
 *     соседние столбцы; прочтения обоих проходов голосуют при сверке строки.
 *  3. Разбор накладной.
 *  4. Если разбор вызывает сомнения — всё то же вторым движком, берётся лучший результат.
 */
import type { Gray } from './image';
import type { OcrLine, OcrPage, OcrStrip } from './ocrTypes';
import { parseDocument, planStrips, type FormatHint } from './parse';
import type { OcrRun, ParsedDoc } from './types';

export interface RecognizeOptions {
  /** tessedit_char_whitelist; пусто — без ограничений */
  whitelist?: string;
}

/** Распознаёт изображение и возвращает строки в координатах этого изображения */
export type Recognizer = (img: Gray, opts: RecognizeOptions) => Promise<OcrLine[]>;

export function cropGray(g: Gray, x0: number, y0: number, x1: number, y1: number, pad = 12): Gray {
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(g.w, Math.ceil(x1)); y1 = Math.min(g.h, Math.ceil(y1));
  const w = Math.max(1, x1 - x0) + pad * 2, h = Math.max(1, y1 - y0) + pad * 2;
  const d = new Uint8ClampedArray(w * h).fill(255);
  for (let y = y0; y < y1; y++) {
    d.set(g.d.subarray(y * g.w + x0, y * g.w + x1), (y - y0 + pad) * w + pad);
  }
  return { w, h, d };
}

function shiftLines(lines: OcrLine[], dx: number, dy: number): OcrLine[] {
  return lines.map((l) => ({
    ...l,
    x0: l.x0 + dx, x1: l.x1 + dx, y0: l.y0 + dy, y1: l.y1 + dy,
    words: l.words.map((w) => ({ ...w, x0: w.x0 + dx, x1: w.x1 + dx, y0: w.y0 + dy, y1: w.y1 + dy })),
  }));
}

/** Сколько слов прочитано уверенно (кириллица от 4 букв): у фото, лежащего на боку, таких почти нет */
export function textQuality(lines: OcrLine[]): number {
  let n = 0;
  for (const l of lines) for (const w of l.words) if (w.conf >= 70 && /[А-Яа-яЁё]{4,}/.test(w.text)) n++;
  return n;
}

type Recognized = { page: OcrPage; doc: ParsedDoc; image: Gray };
type PageExtra = Pick<OcrPage, 'rules' | 'charHeight'>;
/** Предобработанное фото, повёрнутое на 90° по часовой стрелке (cw) или против */
export type Rotated = (cw: boolean) => Promise<{ image: Gray; extra: PageExtra }>;

export async function recognizePage(
  image: Gray,
  extra: PageExtra,
  recognize: Recognizer,
  onStage?: (stage: string, fraction: number) => void,
  rotated?: Rotated,
  hint?: FormatHint,
  /** То же фото, предобработанное с сохранением края листа у рамки кадра (null — маска та же) */
  wider?: () => Promise<{ image: Gray; extra: PageExtra } | null>,
): Promise<{ page: OcrPage; doc: ParsedDoc; image: Gray }> {
  const image0 = image;
  let lines = await recognize(image, {});
  // Фото снято боком (EXIF об этом молчит): текста почти не найдено — пробуем оба поворота и берём лучший
  const q0 = textQuality(lines);
  if (rotated && q0 < 8) {
    for (const cw of [true, false]) {
      onStage?.('Фото повёрнуто — пробуем развернуть', 0);
      const cand = await rotated(cw);
      const l = await recognize(cand.image, {});
      if (textQuality(l) >= Math.max(10, q0 * 3, textQuality(lines) + 1)) { image = cand.image; extra = cand.extra; lines = l; }
    }
  }
  const turned = image !== image0;
  let best = await finishPage(image, extra, lines, recognize, onStage, hint);
  // Итог не сошёлся: возможно, край листа у рамки кадра (часто там столбец «Сумма») принят за стол и стёрт.
  // Повторяем с сохранённым краем и берём результат, если он лучше
  if (wider && !turned && !totalsMatch(best.doc)) {
    onStage?.('Повтор: край листа у рамки кадра', 0);
    const cand = await wider();
    if (cand) {
      const l = await recognize(cand.image, {});
      const alt = await finishPage(cand.image, cand.extra, l, recognize, onStage, hint);
      if (docScore(alt.doc) > docScore(best.doc)) best = alt;
    }
  }
  return best;
}

/** Движок OCR с именем — оно попадает в отметку «чем распознано» */
export interface Engine { name: OcrRun['engine']; recognize: Recognizer }

/**
 * Распознавание с перепроверкой: если разбор основного движка вызывает сомнения (см. trusted),
 * фото читает второй движок, и остаётся более правдоподобный разбор целиком (при равенстве — основной).
 * Любой из движков может не запуститься (нет сети, мало памяти) — тогда работает другой.
 * isAbort — ошибка отмены, её не глотаем.
 */
export async function recognizeWithBackup(
  image: Gray, extra: PageExtra, first: Engine, second: Engine,
  opts: {
    onStage?: (stage: string, fraction: number) => void;
    /** Включается второй движок: разбор первого вызывает сомнения (doubt) или первый не запустился (failed) */
    onSecond?: (why: 'doubt' | 'failed') => void;
    rotated?: Rotated;
    hint?: FormatHint;
    wider?: () => Promise<{ image: Gray; extra: PageExtra } | null>;
    isAbort?: (err: unknown) => boolean;
  } = {},
): Promise<Recognized> {
  const { onStage, onSecond, rotated, hint, wider, isAbort } = opts;
  const by = (r: Recognized, engine: OcrRun['engine'], other?: OcrRun['other']): Recognized =>
    ({ ...r, page: { ...r.page, engine }, doc: { ...r.doc, ocr: [other ? { engine, other } : { engine }] } });
  let main: Recognized;
  try {
    main = await recognizePage(image, extra, first.recognize, onStage, rotated, hint, wider);
  } catch (err) {
    if (isAbort?.(err)) throw err;
    console.warn(`OCR ${first.name} недоступен:`, err);
    onSecond?.('failed');
    return by(await recognizePage(image, extra, second.recognize, onStage, rotated, hint, wider), second.name, 'failed');
  }
  if (trusted(main.doc)) return by(main, first.name);
  onSecond?.('doubt');
  try {
    // Полный прогон с исходного фото: вариант обработки (поворот, край листа), удобный одному движку,
    // другому часто мешает — на нём второй читал хуже, чем мог
    const alt = await recognizePage(image, extra, second.recognize, undefined, rotated, hint, wider);
    return docScore(alt.doc) > docScore(main.doc) ? by(alt, second.name, 'worse') : by(main, first.name, 'worse');
  } catch (err) {
    if (isAbort?.(err)) throw err;
    console.warn(`OCR ${second.name} недоступен:`, err);
    return by(main, first.name, 'failed');
  }
}

const totalsMatch = (doc: ParsedDoc) => doc.issues.some((i) => i.kind === 'totals' && i.level === 'info');

/**
 * Разбору можно верить без перепроверки: итог сошёлся, к строкам нет замечаний, поставщик определён.
 * Одного итога мало: при сдвиге столбцов неверные числа иногда сходятся с другим числом из строки «Итого».
 */
export const trusted = (doc: ParsedDoc) => totalsMatch(doc) && !!doc.supplier
  && !doc.items.some((it) => it.issues.some((i) => i.level !== 'info'));

/** Насколько разбор правдоподобен: сошёлся ли итог, сколько предупреждений и ошибок (в шапке и в строках) */
export function docScore(doc: ParsedDoc): number {
  if (!doc.items.length) return -1000;
  const totals = doc.issues.find((i) => i.kind === 'totals');
  let s = totals?.level === 'info' ? 1000 : totals?.level === 'warn' ? 300 : 0;
  const all = [...doc.issues.filter((i) => i.kind !== 'totals'), ...doc.items.flatMap((it) => it.issues)];
  if (!doc.supplier) s -= 10;
  for (const i of all) s -= i.level === 'error' ? 20 : i.level === 'warn' ? 5 : 0;
  return s;
}

/** Второй проход по столбцам и разбор накладной */
async function finishPage(
  image: Gray, extra: PageExtra, lines: OcrLine[], recognize: Recognizer,
  onStage: ((stage: string, fraction: number) => void) | undefined, hint: FormatHint | undefined,
): Promise<{ page: OcrPage; doc: ParsedDoc; image: Gray }> {
  const page: OcrPage = { width: image.w, height: image.h, lines: [...lines].sort((a, b) => a.y0 - b.y0), ...extra };
  const plan = planStrips(page, hint);
  if (plan.length) {
    const strips: OcrStrip[] = [];
    for (let i = 0; i < plan.length; i++) {
      const s = plan[i];
      onStage?.('Уточнение чисел по столбцам', i / plan.length);
      const pad = 12;
      const crop = cropGray(image, s.x0, s.y0, s.x1, s.y1, pad);
      const sl = await recognize(crop, { whitelist: s.whitelist });
      strips.push({ role: s.role, x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, lines: shiftLines(sl, Math.max(0, Math.floor(s.x0)) - pad, Math.max(0, Math.floor(s.y0)) - pad) });
    }
    page.strips = strips;
  }
  return { page, doc: parseDocument(page, hint), image };
}
