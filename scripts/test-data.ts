/**
 * Данные в браузере и файлы: настройки, справочник, каталог, Excel, буфер обмена, ссылка в Sauda, формат Сэт Кола.
 *   npx tsx scripts/test-data.ts
 */
import * as XLSX from 'xlsx';
import { CatalogIndex, loadCatalog, parseCatalogData, saveCatalog } from '../src/core/catalog';
import { DEFAULT_EXPORT, buildRows, exportFileName, qtyPrice, toReportBlob, toTsv, toXlsxBlob } from '../src/core/export';
import { exportMappingJson, loadMapping, parseMappingJson, saveMapping, type MappingStore } from '../src/core/mapping';
import { parseDocument } from '../src/core/parse';
import { saudaBase, saudaLink, saudaOverride } from '../src/core/sauda';
import type { OcrLine } from '../src/core/ocrTypes';
import type { ParsedDoc, ParsedItem } from '../src/core/types';
import { loadSettings, saveSettings } from '../src/app/storage';
import { summarize } from '../src/app/model';

let fails = 0;
const check = (cond: boolean, msg: string) => { if (!cond) { fails++; console.log(`  FAIL: ${msg}`); } else console.log(`  ok: ${msg}`); };
const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

/** localStorage браузера; full — место кончилось */
const store = new Map<string, string>();
let full = false;
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { if (full) throw new Error('QuotaExceededError'); store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};

console.log('Настройки');
check(loadSettings() === DEFAULT_EXPORT, 'пусто — настройки по умолчанию');
saveSettings({ ...DEFAULT_EXPORT, columns: ['barcode', 'sum'], qtyMode: 'packs' });
check(loadSettings().columns.join() === 'barcode,sum' && loadSettings().qtyMode === 'packs', 'сохранились и прочитались');
const settings = (v: unknown) => { store.set('umag-ocr.settings.v1', typeof v === 'string' ? v : JSON.stringify(v)); return loadSettings(); };
check(settings('{битый') === DEFAULT_EXPORT, 'повреждены — по умолчанию');
check(settings({ columns: ['barcode', 'qty', 'price'] }).columns.join() === DEFAULT_EXPORT.columns.join(), 'старый набор столбцов переводится на новый');
check(settings({ columns: ['нет такого'] }).columns.join() === DEFAULT_EXPORT.columns.join(), 'неизвестные столбцы отбрасываются');
check(settings({ unitRules: [{ from: 'кор', to: 'шт', factor: '12' }, { from: 'x', to: 'y', factor: 0 }, null] }).unitRules.length === 1, 'неверные правила пересчёта отбрасываются');

console.log('Справочник');
const m: MappingStore = { '1::name:чай': { barcode: '4870250850047', name: 'Чай', updated: '' }, '1::fix:ld silver': { barcode: '48744546', name: 'LD Silver', title: 'LD', updated: '' } };
check(saveMapping(m) && JSON.stringify(loadMapping()) === JSON.stringify(m), 'сохранился и прочитался');
const back = parseMappingJson(await exportMappingJson(m).text());
check(JSON.stringify(back) === JSON.stringify(m), 'файл: выгрузка и загрузка дают то же, исправления не теряются');
check(Object.keys(parseMappingJson('{"mapping":{"без ключа":{"barcode":"1"},"1::2":{"barcode":5},"1::3":{"barcode":"7"}}}')).join() === '1::3', 'неверные записи файла пропускаются');
check(throws(() => parseMappingJson('не json')) && throws(() => parseMappingJson('5')), 'не тот файл — ошибка');
store.set('umag-ocr.mapping.v1', '{битый');
check(Object.keys(loadMapping()).length === 0, 'повреждён — пустой, приложение не падает');

console.log('Каталог Sauda');
const book = (rows: unknown[][]) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Лист'); return XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer; };
const items = parseCatalogData(book([
  ['Выгрузка'], ['Название товара', 'Штрихкод', 'Доп. код', 'Закуп. цена', 'Ед. изм', 'Поставщик'],
  ['LD Compact Blue', '48744539', '4032900161136', 1055.6, 'шт', 'JTI'], ['Без штрихкода', '', '', 1, 'шт', ''],
]));
check(items.length === 1 && items[0].barcode === '48744539' && !!items[0].extra?.includes('4032900161136'), 'Excel читается, строка без штрихкода пропущена');
check(saveCatalog(items) && loadCatalog()[0].name === 'LD Compact Blue' && loadCatalog()[0].extra?.[0] === '4032900161136', 'сохранился и прочитался');
check(new CatalogIndex(loadCatalog()).get('4032900161136')?.barcode === '48744539', 'товар находится по дополнительному штрихкоду');
check(throws(() => parseCatalogData(book([['а', 'б'], [1, 2]]))), 'чужая таблица — понятная ошибка');
full = true;
check(!saveCatalog(items) && !saveMapping(m), 'место в браузере кончилось — сообщаем, а не падаем');
full = false;
store.set('umag-ocr.catalog.v1', '{битый');
check(loadCatalog().length === 0, 'повреждён — пустой');

console.log('Файлы и буфер обмена');
const item = (p: Partial<ParsedItem>): ParsedItem => ({ n: 1, name: 'Товар', barcode: '4870250850047', unit: 'шт', qty: 2, price: 50, sum: 100, issues: [], ...p });
const doc = (p: Partial<ParsedDoc>, ...its: ParsedItem[]): ParsedDoc => ({ format: 'z2', formatName: '', supplier: 'ТОО "Прима/Трейд"', number: '7', date: '01.10.2026', issues: [], items: its, ...p });
const evil = doc({}, item({ name: '=HYPERLINK("http://x";"Чай")\t+1' }));
const tsv = toTsv(buildRows(evil, DEFAULT_EXPORT)).split('\t');
check(tsv.length === 5 && !/^[=+\-@]/.test(tsv[2]), 'вставка в Excel: название не станет формулой, табуляция не сдвинет столбцы');
check(toTsv([[-5, 1.5]]) === '-5\t1.5', 'числа не меняются');
const cell = XLSX.read(await toXlsxBlob(buildRows(evil, DEFAULT_EXPORT), DEFAULT_EXPORT.columns).arrayBuffer(), { type: 'array' }).Sheets['Приемка'];
check(cell.C1.t === 's' && !cell.C1.f && cell.A1.t === 's', 'файл Excel: название и штрихкод — текст, не формула');
const pack = item({ qty: 72, price: 376.67, sum: 27120, pack: { count: 3, size: 24 } });
check(qtyPrice(pack, 'packs').qty === 3 && qtyPrice(pack, 'packs').price === 9040 && qtyPrice(pack, 'pcs').qty === 72, 'количество в упаковках и в штуках');
const report = XLSX.read(await toReportBlob([evil, evil, doc({ totals: { sum: 100 } }, item({ barcode: undefined, orig: { qty: 1, unit: 'блок', price: 100 } }))]).arrayBuffer(), { type: 'array' });
check(report.SheetNames.length === 3 && new Set(report.SheetNames).size === 3, 'отчёт: одинаковые накладные — на разных листах');
check(/В накладной: 1 блок по 100/.test(XLSX.utils.sheet_to_csv(report.Sheets[report.SheetNames[2]])), 'отчёт: видно, как было до пересчёта');
check(exportFileName(evil) === 'Sauda_Прима_Трейд_7_01-10-2026.xlsx', 'имя файла без запрещённых знаков');
const sm = summarize(doc({ totals: { sum: 150 } }, item({}), item({ barcode: undefined })));
check(sm.rows === 2 && sm.exportable === 1 && sm.missingBarcode === 1 && sm.totalsOk === false, 'сводка: строки, штрихкоды, расхождение с итогом');

console.log('Адрес Sauda');
const at = (href: string) => ({ href, hostname: new URL(href).hostname });
check(saudaBase(at('https://a.github.io/umag-ocr/')) === 'https://a.github.io/sauda/', 'на сайте — соседняя папка');
check(saudaBase(at('http://localhost:5179/')) === 'http://localhost:5181/' && saudaBase(at('http://x/'), 'https://my') === 'https://my/', 'локально и свой адрес');
store.set('umag-ocr.saudaUrl', 'https://my/');
check(saudaOverride() === 'https://my/', 'свой адрес берётся из настроек браузера');
check(new URL(saudaLink('https://my/', evil, DEFAULT_EXPORT)).search === '', 'данные накладной — после #, на сервер не уходят');

console.log('Формат Сэт Кола');
const line = (text: string, i: number): OcrLine => ({ text, conf: 90, x0: 0, x1: 1000, y0: i * 30, y1: i * 30 + 20, words: [] });
const kola = parseDocument({ width: 1000, height: 300, lines: [
  'НАКЛАДНАЯ № 0637972 ОТ 25.07.2026', 'КОД НАИМЕНОВАНИЕ КОЛ-ВО ЦЕНА ЗА УП',
  '168014 КОКА КОЛА 600МЛ ПЭТ 1X2 3 X 24 7 793,10 23 379,31 16% 3 740,69 27 120,00',
  '168015 ФАНТА 1Л 2 X 12 5 000,00 10 000,00 16% 1 600,00 11 600,00',
  'ВСЕГО ПО СЧЕТУ / НАКЛАДНОЙ : 33 379,31 5 340,69 38 720,00',
].map(line) });
check(kola.format === 'setkola' && kola.items.length === 2 && kola.number === '0637972' && kola.date === '25.07.2026', 'шапка и строки');
check(kola.items[0]?.qty === 72 && kola.items[0]?.sum === 27120 && kola.items[0]?.code === '168014' && kola.items[0]?.name.includes('1X2'), '3 упаковки по 24 → 72 шт, «1X2» в названии не упаковка');
check(kola.totals?.sum === 38720 && kola.issues.some((i) => i.kind === 'totals' && i.level === 'info'), 'итог сходится');

console.log(fails ? `\nОшибок: ${fails}` : '\nДанные и файлы: все проверки пройдены');
process.exit(fails ? 1 : 0);
