// Копирует движок Tesseract (worker + wasm) и языковые модели в public/tesseract,
// чтобы приложение работало без обращения к CDN (в т.ч. офлайн после первой загрузки).
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { createHash } from 'node:crypto';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const out = path.join(root, 'public', 'tesseract');
const coreOut = path.join(out, 'core');
const langOut = path.join(out, 'lang');
fs.mkdirSync(coreOut, { recursive: true });
fs.mkdirSync(langOut, { recursive: true });

const nm = path.join(root, 'node_modules');
fs.copyFileSync(path.join(nm, 'tesseract.js', 'dist', 'worker.min.js'), path.join(out, 'worker.min.js'));
for (const f of fs.readdirSync(path.join(nm, 'tesseract.js-core'))) {
  if (/^tesseract-core.*\.(js|wasm)$/.test(f)) fs.copyFileSync(path.join(nm, 'tesseract.js-core', f), path.join(coreOut, f));
}

// Модели rus/eng (best_int) — те же, что tesseract.js берёт по умолчанию
const LANG_URL = (l) => `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`;
function download(url, dest) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); // иначе соединение остаётся открытым и скрипт не завершается
        download(new URL(res.headers.location, url).toString(), dest).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { reject(new Error(`${url}: HTTP ${res.statusCode}`)); return; }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', reject);
  });
}
for (const l of ['rus', 'eng']) {
  const dest = path.join(langOut, `${l}.traineddata.gz`);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) continue;
  console.log(`Скачиваю языковую модель ${l}...`);
  await download(LANG_URL(l), dest);
}
console.log('OCR-ресурсы готовы: public/tesseract');

// PaddleOCR PP-OCRv5 (Apache-2.0) — второй движок; версия закреплена коммитом, файл — контрольной суммой
const paddleOut = path.join(root, 'public', 'paddle');
fs.mkdirSync(paddleOut, { recursive: true });
const HF = 'https://huggingface.co/PaddlePaddle';
const DET = `${HF}/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d`;
const REC = `${HF}/cyrillic_PP-OCRv5_mobile_rec_onnx/resolve/2cef88145434beb8afa9dd82d77d799eb1ad7b29`;
const sha256 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
for (const [url, name, sum] of [
  [`${DET}/inference.onnx`, 'det.onnx', 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d'],
  [`${REC}/inference.onnx`, 'rec.onnx', '5371ee1ddaa7983cc62d0818d99e982b6804638c85e4f960d59a574094e172e5'],
]) {
  const dest = path.join(paddleOut, name);
  if (fs.existsSync(dest) && sha256(dest) === sum) continue;
  console.log(`Скачиваю модель PaddleOCR ${name}...`);
  await download(url, dest);
  if (sha256(dest) !== sum) throw new Error(`${name}: контрольная сумма не совпала`);
}
// Список символов модели лежит в её настройках: «  - А», кавычки YAML — вокруг знаков препинания
const dictFile = path.join(paddleOut, 'dict.json');
if (!fs.existsSync(dictFile)) {
  const yml = path.join(paddleOut, 'rec.yml');
  await download(`${REC}/inference.yml`, yml);
  const list = fs.readFileSync(yml, 'utf8').split('character_dict:')[1].split(/\r?\n/).filter((l) => l.startsWith('  - ')).map((l) => l.slice(4));
  const dict = list.map((c) => (/^'.*'$/.test(c) ? c.slice(1, -1).replace(/''/g, "'") : /^".*"$/.test(c) ? JSON.parse(c) : c));
  fs.writeFileSync(dictFile, JSON.stringify(dict));
  fs.rmSync(yml);
}
console.log('Второй движок OCR готов: public/paddle');

// pdf.js: кодировки и стандартные шрифты для PDF, в которые они не встроены
const pdfOut = path.join(root, 'public', 'pdfjs');
for (const dir of ['cmaps', 'standard_fonts']) {
  const src = path.join(nm, 'pdfjs-dist', dir);
  if (!fs.existsSync(src)) continue;
  fs.mkdirSync(path.join(pdfOut, dir), { recursive: true });
  for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(pdfOut, dir, f));
}
console.log('Ресурсы PDF готовы: public/pdfjs');
