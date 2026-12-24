/**
 * Второй движок OCR: выбор результата и сборка слов PaddleOCR — без моделей, на искусственных данных.
 *   npx tsx scripts/test-backup.ts
 */
import { fixLookalikes, splitWords, wordsToLines, type CharAt } from '../src/core/paddle';
import { recognizeWithBackup, type Recognizer } from '../src/core/pipeline';
import { mergePages, ocrStatus } from '../src/app/model';
import type { OcrLine } from '../src/core/ocrTypes';

let fails = 0;
const check = (cond: boolean, msg: string) => { if (!cond) { fails++; console.log(`  FAIL: ${msg}`); } else console.log(`  ok: ${msg}`); };

console.log('Слова PaddleOCR');
const box = { x0: 0, y0: 0, x1: 1000, y1: 20 };
const chars = (s: string, x = 10): CharAt[] => [...s].map((c, i) => ({ c, x: x + i * 10, p: 0.9 }));
const texts = (cs: CharAt[]) => splitWords(cs, box).map((w) => w.text).join('|');
check(texts(chars('4WT')) === '4|шт' && texts(chars('24шт')) === '24|шт', '«4WT» и «24шт» → количество и единица');
check(texts([...chars('48'), ...chars('395,00', 200)]) === '48|395,00', 'большой просвет — разные столбцы');
check(texts(chars('18 960,00')) === '18|960,00', 'пробел делит слова');
check(fixLookalikes('сo') === 'со' && fixLookalikes('Garden') === 'Garden' && fixLookalikes('RB') === 'RB', 'похожие латинские буквы правятся только в русских словах');
const at = (text: string, x0: number, y0: number) => ({ text, conf: 90, x0, x1: x0 + 50, y0, y1: y0 + 20 });
check(wordsToLines([at('б', 100, 2), at('в', 0, 40), at('а', 0, 0)]).map((l) => l.text).join('/') === 'а б/в', 'слова собираются в строки слева направо');

console.log('Перепроверка');
/** Накладная-таблица: шапка, три товара и «Итого» */
const page = (total: string): OcrLine[] => wordsToLines([
  at('Товар', 0, 0), at('Кол-во', 400, 0), at('Цена', 600, 0), at('Сумма', 800, 0),
  ...[['4870250850078', '10', '100,00', '1000,00'], ['4870250850047', '20', '150,00', '3000,00'], ['4870250850085', '5', '300,00', '1500,00']]
    .flatMap(([b, q, p, s], i) => [{ ...at('Напиток', 0, 60 + i * 40), x1: 100 }, { ...at(b, 180, 60 + i * 40), x1: 340 }, at(q, 400, 60 + i * 40), at(p, 600, 60 + i * 40), at(s, 800, 60 + i * 40)]),
  at('Итого', 0, 200), at(total, 800, 200),
]);
const img = { w: 1000, h: 300, d: new Uint8ClampedArray(300000).fill(255) };
let calls = 0;
const reads = (lines: OcrLine[]): Recognizer => async (_g, o) => { calls++; return o.whitelist ? [] : lines; };
const run = async (main: OcrLine[], backup: Recognizer, isAbort?: (e: unknown) => boolean) => { calls = 0; return recognizeWithBackup(img, {}, reads(main), backup, { isAbort }); };
let asked = false;
const spy = (r: Recognizer): Recognizer => (g, o) => { asked = true; return r(g, o); };

let r = await run(page('5500,00'), spy(reads([])));
check(r.doc.items.length === 3 && !asked, 'итог сошёлся — второй движок не запускается');
const first = r.doc;
const status = () => ocrStatus(r.doc)?.text;
check(status() === 'OCR: Tesseract', 'отметка: Tesseract');
r = await run(page('9900,00'), spy(reads(page('5500,00'))));
check(asked && r.page.engine === 'paddle' && r.doc.totals?.sum === 5500, 'итог не сошёлся — берётся сошедшийся результат второго движка');
check(status() === 'OCR: PaddleOCR', 'отметка: PaddleOCR');
check(ocrStatus(mergePages(first, r.doc))?.text === 'OCR: Tesseract + PaddleOCR', 'листы прочитаны разными движками — в отметке оба');
r = await run(page('9900,00'), reads([]));
check(!r.page.engine && r.doc.items.length === 3, 'второй движок прочитал хуже — остаётся первый');
check(status() === 'OCR: Tesseract · перепроверено', 'отметка: перепроверено');
const warn = console.warn;
console.warn = () => undefined;
r = await run(page('9900,00'), async () => { throw new Error('нет сети'); });
console.warn = warn;
check(!r.page.engine && r.doc.items.length === 3, 'второй движок не загрузился — остаётся первый');
check(status() === 'OCR: Tesseract · вторая проверка не удалась', 'отметка: вторая проверка не удалась');
let aborted = false;
await run(page('9900,00'), async () => { throw new Error('отмена'); }, () => true).catch(() => { aborted = true; });
check(aborted, 'отмена во время перепроверки не теряется');

console.log(fails ? `\nОшибок: ${fails}` : '\nВторой движок: все проверки пройдены');
process.exit(fails ? 1 : 0);
