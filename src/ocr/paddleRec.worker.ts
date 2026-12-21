/// <reference lib="webworker" />
// Один поток чтения строк PaddleOCR. Таких потоков несколько: на чтение уходит почти всё время, а строки независимы.
import { createModel } from './ort';
import type { RunModel } from '../core/paddle';

/** Первое сообщение потоку — файлы движка и модели */
export interface RecInit { engine: ArrayBuffer; model: ArrayBuffer }
export interface RecRequest { id: number; input: Float32Array; dims: [number, number, number, number] }
export interface RecResponse { id: number; data?: Float32Array; dims?: readonly number[]; error?: string }

let model: Promise<RunModel> | undefined;
const post = (msg: RecResponse, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<RecInit | RecRequest>) => {
  if ('engine' in e.data) {
    model = createModel(e.data.engine, e.data.model);
    model.catch(() => undefined); // ошибка уйдёт в ответ на первый запрос
    return;
  }
  const { id, input, dims } = e.data;
  try {
    const out = await (await model!)(input, dims);
    const data = out.data.slice(); // память движка передать нельзя, только копию
    post({ id, data, dims: [...out.dims] }, [data.buffer]);
  } catch (err) {
    post({ id, error: String(err) });
  }
};
