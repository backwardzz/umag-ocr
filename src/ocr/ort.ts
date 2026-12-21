/** Движок ONNX Runtime для моделей PaddleOCR (только внутри воркеров) */
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { RunModel } from '../core/paddle';

// GitHub Pages не отдаёт заголовки, нужные для многопоточного WASM, — вместо этого несколько воркеров (paddle.worker.ts)
ort.env.wasm.numThreads = 1;

export async function load(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}
export const loadBytes = async (url: string) => (await load(url)).arrayBuffer();
/** Сам движок (15 МБ, в сжатом виде около 4) */
export const loadEngine = () => loadBytes(new URL(wasmUrl, self.location.href).href);

/** engine — файл движка: его и модель скачивает paddle.worker один раз и раздаёт потокам */
export async function createModel(engine: ArrayBuffer, model: ArrayBuffer): Promise<RunModel> {
  ort.env.wasm.wasmBinary = engine;
  const s = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], logSeverityLevel: 3 });
  return async (input, dims) => {
    const out = (await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, dims) }))[s.outputNames[0]];
    return { data: out.data as Float32Array, dims: out.dims };
  };
}
