/// <reference lib="webworker" />
// PaddleOCR в отдельном потоке: движок и модели загружаются при первом обращении,
// поиск строк идёт здесь, чтение строк — в нескольких потоках paddleRec.worker.ts.
import { createModel, load, loadBytes, loadEngine } from './ort';
import { paddleRecognize, type PaddleModels, type RunModel } from '../core/paddle';
import type { OcrLine } from '../core/ocrTypes';
import type { RecInit, RecRequest, RecResponse } from './paddleRec.worker';

export interface PaddleRequest {
  id: number;
  /** Адрес папки с моделями */
  base: string;
  w: number;
  h: number;
  d: Uint8ClampedArray;
  whitelist?: string;
}
export interface PaddleResponse { id: number; lines?: OcrLine[]; error?: string }

/** Сколько пачек строк читать одновременно: половина ядер, на телефонах с малой памятью — не больше двух */
function threads(): number {
  const mem = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  return Math.max(1, Math.min(mem <= 4 ? 2 : 4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
}

/** Модель чтения, у которой одновременно работают n потоков; потоки закрываются вместе с этим воркером */
function recPool(files: RecInit, n: number): RunModel {
  const idle = Array.from({ length: n }, () => {
    const w = new Worker(new URL('./paddleRec.worker.ts', import.meta.url), { type: 'module' });
    w.postMessage(files);
    return w;
  });
  let seq = 0;
  return (input, dims) => new Promise((resolve, reject) => {
    const w = idle.pop();
    if (!w) { reject(new Error('PaddleOCR: нет свободного потока')); return; }
    const id = ++seq;
    const done = () => { w.onmessage = null; w.onerror = null; idle.push(w); };
    w.onmessage = (e: MessageEvent<RecResponse>) => {
      if (e.data.id !== id) return;
      done();
      if (e.data.data && e.data.dims) resolve({ data: e.data.data, dims: e.data.dims });
      else reject(new Error(e.data.error));
    };
    w.onerror = (e) => { done(); reject(new Error(e.message || 'PaddleOCR: поток не запустился')); };
    const req: RecRequest = { id, input, dims };
    w.postMessage(req, [input.buffer]);
  });
}

let models: Promise<PaddleModels> | undefined;
const getModels = (base: string) => (models ??= (async () => {
  const parallel = threads();
  const [dict, engine, detFile, recFile] = await Promise.all([
    load(`${base}/dict.json`).then((r) => r.json() as Promise<string[]>),
    loadEngine(), loadBytes(`${base}/det.onnx`), loadBytes(`${base}/rec.onnx`),
  ]);
  const rec = recPool({ engine, model: recFile }, parallel);
  return { dict, det: await createModel(engine, detFile), rec, parallel };
})());

self.onmessage = async (e: MessageEvent<PaddleRequest>) => {
  const { id, base, w, h, d, whitelist } = e.data;
  let msg: PaddleResponse;
  try {
    msg = { id, lines: await paddleRecognize({ w, h, d }, await getModels(base), whitelist) };
  } catch (err) {
    msg = { id, error: String(err) };
  }
  (self as unknown as Worker).postMessage(msg);
};
