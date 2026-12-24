/**
 * Названия из каталога Sauda (без OCR, на искусственных данных):
 *  1) штрихкод есть в накладной и в каталоге — название из каталога;
 *  2) штрихкода нет — подбирается по названию из накладной, затем название меняется на каталожное;
 *  3) ручная правка названия, ручной ввод штрихкода, очистка каталога, повторное применение.
 *   npx tsx scripts/test-catalog-names.ts
 */
import { CatalogIndex, type CatalogItem } from '../src/core/catalog';
import { itemMapCode, sameReading, type MappingStore } from '../src/core/mapping';
import type { ParsedDoc, ParsedItem } from '../src/core/types';
import { applyCatalog, applyCatalogNames, applyFixes, enrichDoc, learn, switchByName, fillBarcodeByName, newItem, patchItem } from '../src/app/model';
import { isValidEan } from '../src/core/numbers';
import { buildRows, DEFAULT_EXPORT } from '../src/core/export';

const catalogItems: CatalogItem[] = [
  { name: 'Карамель Рошен эвкалипт-ментол 1кг', barcode: '4823077604553', unit: 'кг' },
  { name: 'Сигареты Camel Aroma Red', barcode: '4600000000011', supplier: 'Мегаполис' },
  { name: 'Сигареты Parliament Aqua Blue', barcode: '4600000000028', supplier: 'Мегаполис' },
  { name: 'Chupa Chups ассорти 12г', barcode: '8410031000000' },
  // вкусы одного товара Sauda — дополнительными штрихкодами
  { name: 'Borjomi Energy', barcode: '4860019003623', extra: ['4860019003647', '4860019003685'] },
  // разные товары Sauda с одинаковым названием
  { name: 'Мармелад Strike 70г', barcode: '4680167313029', price: 129 },
  { name: 'Мармелад Strike 70г', barcode: '4607010743475', price: 153 },
];
const catalog = new CatalogIndex(catalogItems);

const item = (p: Partial<ParsedItem>): ParsedItem => ({ n: 1, name: '', qty: 10, price: 100, sum: 1000, issues: [], ...p });
const doc: ParsedDoc = {
  format: 'z2', formatName: 'test', supplier: 'ТОО "ТК "Мегаполис-Казахстан"', supplierBin: '960740000122', issues: [],
  items: [
    item({ name: 'КАРАМЕЛЬ Рошен эвкалипт-ментол КрКФ 1xr', barcode: '4823077604553', barcodeSource: 'invoice' }),
    item({ name: 'Camel Aroma Red', code: '10002269' }),
    item({ name: 'Неизвестный товар без базы', barcode: '4870000000000', barcodeSource: 'invoice' }),
    item({ name: 'PARLTAMENT AQUA BLUE', code: '10000176' }),
    item({ name: 'Товар без штрихкода и без похожих', code: '10009999' }),
  ],
};

let fails = 0;
const check = (cond: boolean, msg: string) => { if (!cond) { fails++; console.log(`  FAIL: ${msg}`); } else console.log(`  ok: ${msg}`); };

console.log('Шаги 1–3: штрихкод из накладной / подбор по названию → название из каталога');
// справочник: код Парламента уже запомнен
const mapping = { '960740000122::10000176': { barcode: '4600000000028', name: 'PARLTAMENT AQUA BLUE', updated: '' } };
let d = enrichDoc(doc, mapping, catalog);
check(d.items[0].name === 'Карамель Рошен эвкалипт-ментол 1кг' && d.items[0].invoiceName === 'КАРАМЕЛЬ Рошен эвкалипт-ментол КрКФ 1xr' && d.items[0].nameSource === 'catalog',
  'EAN из накладной → название из каталога, исходное сохранено');
check(d.items[1].barcode === '4600000000011' && d.items[1].barcodeSource === 'catalog', 'без штрихкода → подобран по названию из накладной');
check(d.items[1].name === 'Сигареты Camel Aroma Red' && d.items[1].invoiceName === 'Camel Aroma Red', '…и название заменено каталожным');
check(d.items[2].name === 'Неизвестный товар без базы' && !d.items[2].nameSource, 'штрихкода нет в каталоге → название из накладной');
check(d.items[3].barcode === '4600000000028' && d.items[3].name === 'Сигареты Parliament Aqua Blue', 'штрихкод из справочника → название из каталога');
check(!d.items[4].barcode && d.items[4].name === 'Товар без штрихкода и без похожих', 'ничего не найдено → строка без изменений');

console.log('Повторное применение ничего не ломает');
const again = applyCatalogNames(applyCatalog(d, catalog), catalog);
check(again.items.every((it, i) => it.name === d.items[i].name && it.invoiceName === d.items[i].invoiceName && it.barcode === d.items[i].barcode),
  'повторный пересчёт даёт тот же результат (поиск идёт по названию из накладной)');

console.log('Ручные правки');
const manualName = applyCatalogNames({ ...d, items: d.items.map((it, i) => (i === 0 ? patchItem(it, { name: 'Мой вариант' }) : it)) }, catalog);
check(manualName.items[0].name === 'Мой вариант' && manualName.items[0].nameSource === 'manual', 'название, исправленное вручную, не заменяется');
check(manualName.items[0].invoiceName === 'КАРАМЕЛЬ Рошен эвкалипт-ментол КрКФ 1xr', '…название из накладной сохранено');
const manualCode = applyCatalogNames({ ...d, items: d.items.map((it, i) => (i === 4 ? patchItem(it, { barcode: '8410031000000' }) : it)) }, catalog);
check(manualCode.items[4].name === 'Chupa Chups ассорти 12г' && manualCode.items[4].invoiceName === 'Товар без штрихкода и без похожих',
  'штрихкод введён вручную → название из каталога');
const confirm = applyCatalogNames({ ...d, items: d.items.map((it, i) => (i === 1 ? patchItem(it, { barcode: it.barcode }) : it)) }, catalog);
check(confirm.items[1].name === 'Сигареты Camel Aroma Red' && confirm.items[1].barcodeSource === 'manual', 'кнопка «верно» сохраняет каталожное название');
check(itemMapCode({ name: 'Сигареты Camel Aroma Red', invoiceName: 'Camel Aroma Red' }) === 'name:camel aroma red',
  'ключ справочника для товара без кода — по названию из накладной');

console.log('Каталог очищен');
const cleared = applyCatalogNames(applyCatalog(d, undefined), undefined);
check(cleared.items[0].name === 'КАРАМЕЛЬ Рошен эвкалипт-ментол КрКФ 1xr' && !cleared.items[0].nameSource, 'названия вернулись к накладной');
check(!cleared.items[1].barcode && cleared.items[1].name === 'Camel Aroma Red', 'автоподобранный штрихкод убран, название из накладной');
check(cleared.items[3].barcode === '4600000000028' && cleared.items[3].name === 'PARLTAMENT AQUA BLUE', 'штрихкод из справочника остался, название из накладной');

console.log('Штрихкод с ошибкой OCR исправляется по каталогу');
// 4823077604553 прочитан как 4823077604563: контрольная цифра не сходится, в каталоге — ровно один похожий
const misread: ParsedDoc = { ...doc, items: [item({ name: 'КАРАМЕЛЬ Рошен', barcode: '4823077604563', code: '4823077604563', barcodeSource: 'invoice' }),
  // соседний вкус той же марки: верный EAN, отличается от каталожного в двух цифрах, названия похожи
  item({ name: 'КАРАМЕЛЬ Рошен эвкалипт', barcode: '4823077604546', barcodeSource: 'invoice' })] };
const fx = applyCatalogNames(applyCatalog(misread, catalog), catalog);
check(fx.items[0].barcode === '4823077604553' && fx.items[0].barcodeSource === 'catalog' && fx.items[0].catalogMatch?.by === 'fix'
  && fx.items[0].ocrBarcode === '4823077604563', 'неверная контрольная цифра, в каталоге один похожий → исправлен');
check(fx.items[0].name === 'Карамель Рошен эвкалипт-ментол 1кг', '…и название из каталога');
check(isValidEan('4823077604546') && fx.items[1].barcode === '4823077604546' && fx.items[1].barcodeSource === 'invoice',
  'верный EAN, которого нет в каталоге (новый товар или соседний вкус), не трогаем');
const fxAgain = applyCatalog(fx, catalog);
check(fxAgain.items[0].barcode === '4823077604553' && fxAgain.items[0].ocrBarcode === '4823077604563', 'повторный пересчёт исправления не ломает');
const fxCleared = applyCatalog(fx, undefined);
check(fxCleared.items[0].barcode === '4823077604563' && fxCleared.items[0].barcodeSource === 'invoice' && !fxCleared.items[0].ocrBarcode,
  'каталог очищен → штрихкод как в накладной');

console.log('Файл для Sauda: складываются штрихкоды одного товара Sauda, а не одинаковые названия');
const flavors: ParsedDoc = { ...doc, items: [
  item({ name: 'энергетик оригинальный', barcode: '4860019003623', qty: 5, price: 631, sum: 3155, barcodeSource: 'invoice' }),
  item({ name: 'энергетик вишня', barcode: '4860019003647', qty: 5, price: 631, sum: 3155, barcodeSource: 'invoice' }),
  item({ name: 'энергетик цитрус', barcode: '4860019003685', qty: 1, price: 1, sum: 1, barcodeSource: 'invoice' }),
  item({ name: 'Strike Огурец', barcode: '4680167313029', qty: 5, price: 129, sum: 645, barcodeSource: 'invoice' }),
  item({ name: 'Strike Дринксы', barcode: '4607010743475', qty: 5, price: 153, sum: 765, barcodeSource: 'invoice' }),
] };
const fl = buildRows(enrichDoc(flavors, {}, catalog), DEFAULT_EXPORT);
check(fl.length === 3, `строк в файле: ${fl.length} (вкусы Borjomi — одна строка, два разных мармелада — две)`);
check(fl[0][0] === '4860019003623' && fl[0][1] === 11, 'вкусы одного товара: основной штрихкод товара, количество сложено (5 + 5 + 1)');
check(fl[1][0] === '4680167313029' && fl[2][0] === '4607010743475', 'одинаковое название у разных товаров Sauda — строки не складываются');
const noCat = buildRows(applyCatalogNames(enrichDoc(flavors, {}, catalog), undefined), DEFAULT_EXPORT);
check(noCat.length === 5, 'каталог очищен — каждая строка отдельно');

console.log('Доп. код товара Sauda (колонка D) → основной штрихкод (колонка B)');
{
  const d0: ParsedDoc = { ...doc, items: [
    item({ name: 'Боржоми Энерджи вишня', barcode: '4860019003647', barcodeSource: 'invoice' }),
    item({ name: 'Боржоми Энерджи', barcode: '4860019003623', barcodeSource: 'invoice' }),
  ] };
  const d1 = applyCatalogNames(d0, catalog);
  check(d1.items[0].barcode === '4860019003623' && d1.items[0].altBarcode === '4860019003647', 'доп. код из накладной заменён основным, исходный сохранён');
  check(d1.items[1].barcode === '4860019003623' && d1.items[1].altBarcode === undefined, 'основной штрихкод не трогается');
  check(applyCatalogNames(d1, catalog) === d1, 'повторное применение ничего не меняет');
  const rows = buildRows(d1, { ...DEFAULT_EXPORT, header: false });
  check(rows.length === 1 && rows[0][0] === '4860019003623' && rows[0][1] === 20, `в файле одна строка с основным штрихкодом: ${JSON.stringify(rows[0])}`);
  const typed = applyCatalogNames({ ...d0, items: [patchItem(d0.items[1], { barcode: '4860019003685' })] }, catalog);
  check(typed.items[0].barcode === '4860019003623' && typed.items[0].altBarcode === '4860019003685', 'доп. код, введённый вручную, тоже заменяется');
  const cleared = applyCatalogNames(d1, undefined);
  check(cleared.items[0].barcode === '4860019003647' && cleared.items[0].altBarcode === undefined, 'каталог очищен — возвращается штрихкод из накладной');
}

console.log('Новая строка: ввели название — штрихкод из каталога');
{
  const typed = (it: ParsedItem, name: string) => applyCatalogNames({ ...doc, items: [fillBarcodeByName(patchItem(it, { name }), doc, catalog)] }, catalog).items[0];
  const a = typed(newItem(1), 'чупа чупс ассорти 12г');
  check(a.barcode === '8410031000000' && a.barcodeSource === 'catalog', `штрихкод подобран по введённому названию: ${a.barcode}`);
  check(a.name === 'Chupa Chups ассорти 12г' && a.invoiceName === 'чупа чупс ассорти 12г', 'название — из каталога, введённое сохранено');
  const b = typed(a, 'Сигареты Camel Aroma Red');
  check(b.barcode === '4600000000011' && b.name === 'Сигареты Camel Aroma Red', 'название изменили — штрихкод подобран заново');
  const c = typed(b, 'товар которого нет в базе');
  check(c.barcode === undefined && c.name === 'товар которого нет в базе', 'не нашлось — прежнее автозаполнение снято, название как ввели');
  const manual = patchItem(newItem(1), { barcode: '4870000000000' });
  check(typed(manual, 'чупа чупс ассорти 12г').barcode === '4870000000000', 'штрихкод, введённый вручную, не заменяется');
  check(fillBarcodeByName(patchItem(newItem(1), { name: 'чупа чупс ассорти 12г' }), doc, undefined).barcode === undefined, 'без каталога ничего не подставляется');
}

console.log('Исправление запоминается: в накладной Silver, а подставился Blue');
{
  const BLUE = '48744539', SILVER = '48744546';
  const cat = new CatalogIndex([{ name: 'LD Compact Blue', barcode: BLUE }, { name: 'LD Compact Silver', barcode: SILVER }]);
  const sk = '960740000122';
  const mk = (...items: ParsedItem[]): ParsedDoc => ({ ...doc, items });
  /** Как в App: правка строки 0 → что запомнилось и что стало с накладной */
  const edit = (dc: ParsedDoc, m: MappingStore, patch: Partial<ParsedItem>, c: CatalogIndex | undefined = cat) => {
    const e = patchItem(dc.items[0], patch);
    const after = 'name' in patch ? fillBarcodeByName(switchByName(e, c), dc, c) : e;
    const l = learn(m, dc, dc.items[0], after, patch);
    const next = { ...dc, items: dc.items.map((x, i) => (i === 0 ? after : x)) };
    return { m: l?.mapping ?? m, learned: !!l, doc: applyCatalogNames(l ? applyFixes(next, l.mapping) : next, c) };
  };
  const silver = (p: Partial<ParsedItem> = {}) => item({ name: 'LD Compact Silver', ...p });
  const blue = (p: Partial<ParsedItem> = {}) => item({ name: 'LD Compact Blue', ...p });
  const is = (it: ParsedItem, bc: string, name: string) => it.barcode === bc && it.name === name;

  // код Silver прочитан как код Blue
  const m0: MappingStore = { [`${sk}::10005001`]: { barcode: BLUE, name: 'LD Compact Blue', updated: '' } };
  const one = enrichDoc(mk(silver({ code: '10005001' }), silver({ code: '10005001' })), m0, cat);
  check(is(one.items[0], BLUE, 'LD Compact Blue'), 'до исправления подставляется Blue (как у пользователя)');
  const r = edit(one, m0, { name: 'LD Compact Silver' });
  check(is(r.doc.items[0], SILVER, 'LD Compact Silver'), 'исправили название → сменился и штрихкод');
  check(is(r.doc.items[1], SILVER, 'LD Compact Silver'), 'вторая такая же строка этой накладной исправлена тоже');
  const saved = JSON.parse(JSON.stringify(r.m)) as MappingStore;
  const next = enrichDoc(mk(silver({ code: '10005001' }), blue({ code: '10005001' }), silver({ name: 'LD Compact Sllver', code: '10005001' })), saved, cat);
  check(is(next.items[0], SILVER, 'LD Compact Silver'), 'следующая накладная: сразу Silver');
  check(is(next.items[1], BLUE, 'LD Compact Blue'), '…а настоящий Blue остался Blue');
  check(is(next.items[2], SILVER, 'LD Compact Silver'), '…и с ошибкой OCR в букве — тоже Silver');
  check(saved[`${sk}::10005001`].barcode === BLUE, 'код Blue в справочнике не испорчен');
  const other = enrichDoc({ ...mk(silver({ code: '10005001' })), supplierBin: '111111111111' }, saved, cat);
  check(!other.items[0].readName, 'к другому поставщику исправление не применяется');
  const back = edit(next, saved, { barcode: BLUE });
  check(is(enrichDoc(mk(silver({ code: '10005001' })), back.m, cat).items[0], BLUE, 'LD Compact Blue'), 'передумали — новое исправление заменяет старое');

  // исправили штрихкод, а не название
  const viaCode = edit(one, m0, { barcode: SILVER });
  check(is(enrichDoc(mk(silver({ code: '10005001' })), viaCode.m, cat).items[0], SILVER, 'LD Compact Silver'), 'исправили штрихкод → тоже запомнилось');

  // в накладной напечатан штрихкод Blue
  const printed = (bc: string, n = 'LD Compact Silver') => item({ name: n, barcode: bc, code: bc, barcodeSource: 'invoice' });
  const p = edit(enrichDoc(mk(printed(BLUE)), {}, cat), {}, { name: 'LD Compact Silver' });
  const pn = enrichDoc(mk(printed(BLUE), printed(BLUE, 'LD Compact Blue'), printed('4870000000000')), p.m, cat);
  check(is(pn.items[0], SILVER, 'LD Compact Silver') && pn.items[1].barcode === BLUE, 'напечатан штрихкод Blue при названии Silver → Silver, Blue не задет');
  check(pn.items[2].barcode === '4870000000000', 'другой напечатанный штрихкод при том же названии не заменяется');

  // товара с таким названием в каталоге нет
  const onlyBlue = new CatalogIndex([{ name: 'LD Compact Blue', barcode: BLUE }]);
  const t = edit(enrichDoc(mk(silver({ code: '10005001' })), m0, onlyBlue), m0, { name: 'LD Compact Silver' }, onlyBlue);
  const tn = enrichDoc(mk(silver({ code: '10005001' })), t.m, onlyBlue);
  check(is(tn.items[0], BLUE, 'LD Compact Silver'), 'в каталоге нет Silver → запомнилось название, штрихкод прежний');

  // без кода и правка других полей
  const nc = edit(enrichDoc(mk(silver()), { [`${sk}::name:ld compact silver`]: { barcode: BLUE, name: 'LD Compact Silver', updated: '' } }, cat), {}, { name: 'LD Compact Silver' });
  check(is(enrichDoc(mk(silver()), nc.m, cat).items[0], SILVER, 'LD Compact Silver'), 'строка без кода → запомнилось');
  // Blue подобран автоматически по похожему названию
  const garbled = () => mk(silver({ name: 'LD Compact Blr' }));
  const auto = enrichDoc(garbled(), {}, cat);
  check(auto.items[0].barcode === BLUE && auto.items[0].barcodeSource === 'catalog', 'автозаполнение ошиблось: Blue');
  const au = edit(auto, {}, { name: 'LD Compact Silver' });
  check(is(enrichDoc(garbled(), au.m, cat).items[0], SILVER, 'LD Compact Silver'), 'исправили автозаполнение → запомнилось');
  const rough = edit(auto, {}, { name: 'Compact Silver' });
  const ok = edit(rough.doc, rough.m, { barcode: rough.doc.items[0].barcode, approved: true });
  check(is(enrichDoc(garbled(), ok.m, cat).items[0], SILVER, 'LD Compact Silver'), 'неточное название + «верно» → запомнилось');
  check(!edit(one, m0, { qty: 5 }).learned, 'правка количества в справочник ничего не пишет');
  check(!sameReading('LD Compact Silver', 'LD Compact Blue') && !sameReading('Pepsi 0,45', 'Pepsi 0,5') && sameReading('Compact Silver', 'compact sllver'), 'сравнение названий: цвет и объём различаются, ошибка в букве — нет');
}

console.log(fails ? `\nОшибок: ${fails}` : '\nНазвания из каталога: все проверки пройдены');
process.exit(fails ? 1 : 0);
