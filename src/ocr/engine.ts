/**
 * Распознавание фото накладной в браузере:
 * фото -> (воркер) предобработка -> Tesseract (rus+eng) в два прохода -> разбор формата;
 * итог не сошёлся -> то же фото читает PaddleOCR, остаётся лучший разбор.
 */
import { createWorker, type Worker as TessWorker, PSM } from 'tesseract.js';
import { Capacitor } from '@capacitor/core';
import { toOcrPage, type OcrPage } from '../core/ocrTypes';
import { recognizeWithBackup, type Recognizer } from '../core/pipeline';
import { grayToRGBA, type Gray } from '../core/image';
import type { ParsedDoc } from '../core/types';
import type { FormatHint } from '../core/parse';
import type { PreprocessRequest, PreprocessResponse } from './preprocess.worker';
import type { PaddleRequest, PaddleResponse } from './paddle.worker';
import type { OcrLine } from '../core/ocrTypes';

export interface RecognizeResult {
  page: OcrPage;
  doc: ParsedDoc;
  /** Обработанное изображение (то, что «видел» OCR) */
  processedUrl: string;
}

export type Progress = (stage: string, fraction: number) => void;

const BASE = import.meta.env.BASE_URL;
/** Максимальная сторона фото для анализа — больше не нужно и тяжело для памяти телефона */
const MAX_SIDE = 3200;

let tessPromise: Promise<TessWorker> | null = null;
let onTessProgress: ((p: number) => void) | null = null;

function getTesseract(): Promise<TessWorker> {
  if (!tessPromise) {
    const abs = (p: string) => new URL(BASE + p, location.href).toString();
    tessPromise = (async () => {
      const w = await createWorker(['rus', 'eng'], 1, {
        workerPath: abs('tesseract/worker.min.js'),
        corePath: abs('tesseract/core'),
        langPath: abs('tesseract/lang'),
        // в APK сборщик Android распаковывает «*.traineddata.gz» и убирает «.gz» — там модели лежат несжатыми
        gzip: !Capacitor.isNativePlatform(),
        logger: (m: { status: string; progress: number }) => {
          if (m.status === 'recognizing text') onTessProgress?.(m.progress);
        },
      });
      await w.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      return w;
    })();
    tessPromise.catch(() => { tessPromise = null; });
  }
  return tessPromise;
}

let ppWorker: Worker | null = null;
let ppSeq = 0;
function preprocessInWorker(img: ImageData, keepPaperBorder = false): Promise<PreprocessResponse> {
  if (!ppWorker) ppWorker = new Worker(new URL('./preprocess.worker.ts', import.meta.url), { type: 'module' });
  const id = ++ppSeq;
  return new Promise((resolve, reject) => {
    const onMsg = (e: MessageEvent<PreprocessResponse>) => {
      if (e.data.id !== id) return;
      ppWorker!.removeEventListener('message', onMsg);
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data);
    };
    ppWorker!.addEventListener('message', onMsg);
    const req: PreprocessRequest = { id, data: img.data, width: img.width, height: img.height, keepPaperBorder };
    ppWorker!.postMessage(req, [img.data.buffer]);
  });
}

let paddleWorker: Worker | null = null;
let paddleSeq = 0;
/** Второй движок: воркер создаётся при первом обращении, тогда же скачиваются движок и модели */
function paddleInWorker(g: Gray, whitelist?: string): Promise<OcrLine[]> {
  const w = (paddleWorker ??= new Worker(new URL('./paddle.worker.ts', import.meta.url), { type: 'module' }));
  const id = ++paddleSeq;
  return new Promise((resolve, reject) => {
    const done = () => { w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); };
    const onMsg = (e: MessageEvent<PaddleResponse>) => {
      if (e.data.id !== id) return;
      done();
      if (e.data.lines) resolve(e.data.lines);
      else reject(new Error(e.data.error));
    };
    const onErr = (e: ErrorEvent) => { done(); reject(new Error(e.message || 'PaddleOCR не запустился')); };
    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
    const req: PaddleRequest = { id, base: new URL(`${BASE}paddle`, location.href).href, w: g.w, h: g.h, d: g.d, whitelist };
    w.postMessage(req);
  });
}

/** Движок занимает сотни мегабайт — после перепроверки память телефона освобождаем */
function stopPaddle() {
  paddleWorker?.terminate();
  paddleWorker = null;
}

/** Декодирует фото с учётом EXIF-поворота и уменьшает слишком большие */
export async function loadImageData(file: Blob, quarterTurns: -1 | 0 | 1 = 0): Promise<ImageData> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  // quarterTurns: фото снято боком — поворачиваем на 90° по часовой (1) или против (-1)
  const cw = quarterTurns ? h : w, ch = quarterTurns ? w : h;
  const canvas = new OffscreenCanvas(cw, ch);
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  if (quarterTurns) {
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((quarterTurns * Math.PI) / 2);
    ctx.translate(-w / 2, -h / 2);
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return ctx.getImageData(0, 0, cw, ch);
}

function grayToPng(g: Gray): Promise<Blob> {
  const canvas = new OffscreenCanvas(g.w, g.h);
  canvas.getContext('2d')!.putImageData(new ImageData(grayToRGBA(g) as Uint8ClampedArray<ArrayBuffer>, g.w, g.h), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

/** Распознавание отменено пользователем (фото убрали из списка) */
export const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';
const abortError = () => new DOMException('Распознавание отменено', 'AbortError');

/**
 * Остановить идущее распознавание можно только вместе с воркерами: Tesseract не прерывает начатую страницу.
 * Следующее фото запустит их заново (модели уже в кэше браузера, это пара секунд).
 */
function stopWorkers() {
  const t = tessPromise;
  tessPromise = null;
  t?.then((w) => w.terminate()).catch(() => undefined);
  stopPaddle();
  ppWorker?.terminate();
  ppWorker = null;
}

/** Очередь: Tesseract-воркер один, поэтому распознаём строго по одному фото */
let chain: Promise<unknown> = Promise.resolve();

/** signal — отмена: фото в очереди просто пропускается, идущее распознавание останавливается сразу */
/** hint — формат первого листа, когда распознаётся лист-продолжение («Добавить лист») */
export function recognizeInvoice(file: Blob, onProgress: Progress, signal?: AbortSignal, hint?: FormatHint): Promise<RecognizeResult> {
  // отменённая работа не должна продолжаться на воркерах следующего фото
  const check = () => { if (signal?.aborted) throw abortError(); };
  const work = async (): Promise<RecognizeResult> => {
    try {
      onProgress('Подготовка изображения', 0.02);
      const tessReady = getTesseract();
      const img = await loadImageData(file);
      check();
      onProgress('Выравнивание и очистка фото', 0.05);
      const pre = await preprocessInWorker(img);
      check();
      const image: Gray = { w: pre.width, h: pre.height, d: new Uint8ClampedArray(pre.width * pre.height) };
      for (let i = 0; i < image.d.length; i++) image.d[i] = pre.rgba[i * 4];
      const processedPng = await grayToPng(image);
      onProgress('Загрузка OCR-движка', 0.15);
      const tess = await tessReady;
      check();

      // Первый проход (вся страница) — до 70% прогресса, второй (столбцы) — остальное
      let pass = 0;
      onTessProgress = (p) => !signal?.aborted && onProgress(pass === 0 ? 'Распознавание текста' : 'Уточнение чисел по столбцам', pass === 0 ? 0.2 + p * 0.5 : 0.7);
      const recognize: Recognizer = async (g, opts) => {
        check();
        await tess.setParameters({ tessedit_char_whitelist: opts.whitelist ?? '' });
        const png = g === image ? processedPng : await grayToPng(g);
        const { data } = await tess.recognize(png, {}, { text: true, blocks: true });
        pass++;
        return toOcrPage(data, g.w, g.h).lines;
      };
      const toGrayImage = (p: PreprocessResponse): Gray => {
        const g: Gray = { w: p.width, h: p.height, d: new Uint8ClampedArray(p.width * p.height) };
        for (let i = 0; i < g.d.length; i++) g.d[i] = p.rgba[i * 4];
        return g;
      };
      let backupPass = 0;
      const backup: Recognizer = async (g, opts) => {
        check();
        const lines = await paddleInWorker(g, opts.whitelist);
        check();
        onProgress('Итог не сошёлся — перепроверяем вторым способом', Math.min(0.98, 0.72 + ++backupPass * 0.03));
        return lines;
      };
      const { page, doc, image: used } = await recognizeWithBackup(image, { rules: pre.rules, charHeight: pre.charHeight }, recognize, backup, {
        onStage: (stage, f) => { if (!signal?.aborted) onProgress(stage, 0.7 + f * 0.28); },
        onBackup: () => { onTessProgress = null; onProgress('Итог не сошёлся — перепроверяем вторым способом', 0.72); },
        isAbort,
        hint,
        rotated: async (cw) => {
          pass = 0;
          const p = await preprocessInWorker(await loadImageData(file, cw ? 1 : -1));
          check();
          return { image: toGrayImage(p), extra: { rules: p.rules, charHeight: p.charHeight } };
        },
        wider: async () => {
          const p = await preprocessInWorker(await loadImageData(file), true);
          check();
          return p.borderAdded ? { image: toGrayImage(p), extra: { rules: p.rules, charHeight: p.charHeight } } : null;
        },
      });
      const shownPng = used === image ? processedPng : await grayToPng(used);
      if (import.meta.env.DEV) {
        const g = globalThis as Record<string, unknown>;
        g.__ocrPages = [...((g.__ocrPages as OcrPage[] | undefined) ?? []), page];
      }
      onProgress('Готово', 1);
      return { page, doc, processedUrl: URL.createObjectURL(shownPng) };
    } finally {
      if (!signal?.aborted) { onTessProgress = null; stopPaddle(); }
    }
  };
  const run = (): Promise<RecognizeResult> => {
    if (signal?.aborted) return Promise.reject(abortError());
    if (!signal) return work();
    return new Promise<RecognizeResult>((resolve, reject) => {
      const onAbort = () => { onTessProgress = null; stopWorkers(); reject(abortError()); };
      signal.addEventListener('abort', onAbort, { once: true });
      // после отмены work() может не завершиться никогда (воркер остановлен) — очередь его не ждёт
      work().then(resolve, (e) => reject(signal.aborted ? abortError() : e)).finally(() => signal.removeEventListener('abort', onAbort));
    });
  };
  const p = chain.then(run, run);
  chain = p.catch(() => undefined);
  return p;
}
