import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import * as XLSX from 'xlsx';

/**
 * Приложение целиком, с настоящими движками OCR. Накладная выдуманная: рисуется здесь же и снимается «на фото».
 * В накладной напечатан «LD Compact Silver», а его штрихкод в каталоге принадлежит «LD Compact Blue».
 */
const ROWS = [
  ['Напиток Лимонад Груша 0,5 л', '4870250850078', 10, 100],
  ['LD Compact Silver', '4870250850047', 20, 150],
  ['Печенье Овсяное 300 г', '4870250850085', 5, 300],
] as const;
const CATALOG = [
  { name: 'Лимонад Груша', barcode: '4870250850078', unit: 'шт' }, { name: 'LD Compact Blue', barcode: '4870250850047', unit: 'шт' },
  { name: 'LD Compact Silver', barcode: '48744546', unit: 'шт' }, { name: 'Печенье Овсяное', barcode: '4870250850085', unit: 'шт' },
];
const money = (x: number) => x.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
let photo: Buffer, pdf: Buffer;

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 1.5 });
  const sum = ROWS.reduce((s, r) => s + r[2] * r[3], 0);
  await page.setContent(`<style>body{font:22px Arial,"Liberation Sans",sans-serif;margin:60px;background:#fff}table{border-collapse:collapse;width:100%;margin-top:30px}
    td,th{border:2px solid #000;padding:12px 10px;font:22px Arial,"Liberation Sans",sans-serif}.r{text-align:right}</style>
    <h2>Расходная накладная № 449092 от 1 октября 2026 г.</h2>
    <p>Поставщик &nbsp;&nbsp;&nbsp; Товарищество с ограниченной ответственностью "Айс-плюс"</p><p>Покупатель &nbsp;&nbsp;&nbsp; Магазин Пример</p>
    <table><tr><th>№ п/п</th><th>Штрихкод</th><th>Товар</th><th>Количество</th><th>Цена</th><th>Сумма</th></tr>
    ${ROWS.map(([n, b, q, p], i) => `<tr><td>${i + 1}</td><td>${b}</td><td style="width:45%">${n}</td><td class=r>${q},000 шт</td><td class=r>${money(p)}</td><td class=r>${money(q * p)}</td></tr>`).join('')}</table>
    <p class=r>Итого: &nbsp;&nbsp;&nbsp; ${money(sum)}</p><p>Всего наименований ${ROWS.length}, на сумму ${money(sum)} KZT</p>`);
  photo = await page.screenshot({ type: 'png' });
  pdf = await page.pdf({ width: '1500px', height: '900px' });
  await page.close();
});

const errors: string[] = [];
test.beforeEach(({ page }) => { errors.length = 0; page.on('pageerror', (e) => errors.push(String(e))); });
test.afterEach(() => expect(errors, 'ошибки в консоли').toEqual([]));

async function open(page: Page, catalog = false) {
  await page.goto('/');
  if (catalog) { await page.evaluate((c) => localStorage.setItem('umag-ocr.catalog.v1', JSON.stringify(c)), CATALOG); await page.reload(); }
}
async function scan(page: Page, file = { name: 'накладная.png', mimeType: 'image/png', buffer: photo }) {
  await page.locator('input[type=file][multiple]').first().setInputFiles(file);
  await expect(page.locator('table.items tbody tr')).toHaveCount(3, { timeout: 100_000 });
}
const name = (page: Page, row: number) => page.getByLabel(`Наименование, строка ${row}`);
const row = (page: Page, n: number) => page.locator('table.items tbody tr').nth(n - 1);
/** Первый — настоящий; анимация при смене итога держит рядом скрытые копии */
const totals = (page: Page) => page.locator('.totals-bar').first();
const barcode = (page: Page, n: number) => row(page, n).locator('.c-bc input');

test('фото → строки, итог, отметка OCR, Excel, буфер и Sauda', async ({ page, context }) => {
  await open(page);
  await scan(page);
  for (const [i, r] of ROWS.entries()) await expect(barcode(page, i + 1)).toHaveValue(r[1]);
  await expect(totals(page)).toContainText('Сходится с итогом');
  await expect(page.locator('.summary')).toContainText('OCR: PaddleOCR');

  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel' }).click()]);
  const wb = XLSX.read(fs.readFileSync(await file.path()));
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  expect(rows.map((x) => [x[0], x[1], x[4]])).toEqual(ROWS.map((r) => [r[1], r[2], r[3]]));

  await page.getByRole('button', { name: 'Копировать' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('4870250850078\t10\t');

  await context.route('http://localhost:5181/**', (r) => r.fulfill({ contentType: 'text/html', body: 'Sauda' }));
  const [sauda] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'В Sauda', exact: true }).click()]);
  await sauda.waitForURL(/invoice/);
  const d = new URL(sauda.url()).hash.split('d=')[1];
  const sent = JSON.parse(Buffer.from(d, 'base64url').toString('utf8')) as { items: { barcode: string; qty: number; price: number }[] };
  expect(sent.items.map((x) => [x.barcode, x.qty, x.price])).toEqual(ROWS.map((r) => [r[1], r[2], r[3]]));
});

test('исправил один раз — в следующей накладной сразу верно; удалил из справочника — забыл', async ({ page }) => {
  await open(page, true);
  await scan(page);
  await expect(name(page, 2)).toHaveValue('LD Compact Blue');
  await name(page, 2).fill('LD Compact Silver');
  await name(page, 2).press('Enter');
  await expect(barcode(page, 2)).toHaveValue('48744546');
  await expect(page.locator('.toast')).toContainText('Запомнено исправление');

  await page.reload();
  await scan(page);
  await expect(name(page, 2)).toHaveValue('LD Compact Silver');
  await expect(barcode(page, 2)).toHaveValue('48744546');
  await expect(barcode(page, 1)).toHaveValue('4870250850078');

  await page.getByRole('button', { name: 'Справочник кодов' }).click();
  await expect(page.locator('.maplist li')).toHaveCount(1);
  await expect(page.locator('.maplist')).toContainText('исправление');
  await page.locator('.maplist').getByRole('button', { name: 'Удалить' }).click();
  await expect(page.locator('.maplist li')).toHaveCount(0);
  await page.reload();
  await scan(page);
  await expect(name(page, 2)).toHaveValue('LD Compact Blue');
});

test('PDF читается так же, как фото', async ({ page }) => {
  await open(page);
  await scan(page, { name: 'накладная.pdf', mimeType: 'application/pdf', buffer: pdf });
  for (const [i, r] of ROWS.entries()) await expect(barcode(page, i + 1)).toHaveValue(r[1]);
  await expect(totals(page)).toContainText('Сходится с итогом');
});

test('PaddleOCR не загрузился — читает Tesseract', async ({ page }) => {
  await page.route(/paddle\/.*\.onnx/, (r) => r.abort());
  await open(page);
  await scan(page);
  for (const [i, r] of ROWS.entries()) await expect(barcode(page, i + 1)).toHaveValue(r[1]);
  await expect(page.locator('.summary')).toContainText('OCR: Tesseract');
});

test('правки строк: количество, массовый пересчёт, удаление, новая строка', async ({ page }) => {
  await open(page, true);
  await scan(page);
  const qty = row(page, 1).locator('.c-qty input');
  await qty.fill('12');
  await qty.press('Enter');
  await expect(row(page, 1).locator('.c-sum')).toContainText('1 200,00');
  await expect(totals(page)).not.toContainText('Сходится с итогом');
  await page.getByLabel('Выбрать строку 3').click();
  await page.getByRole('button', { name: '1 блок → 10 шт' }).click();
  await expect(row(page, 3).locator('.c-qty input')).toHaveValue('50');
  await expect(row(page, 3).locator('.c-sum')).toContainText('1 500,00');
  await page.getByRole('button', { name: 'Удалить строку 3' }).click();
  await expect(page.locator('table.items tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'Добавить строку' }).click();
  await name(page, 3).fill('Печенье Овсяное');
  await name(page, 3).press('Enter');
  await expect(barcode(page, 3)).toHaveValue('4870250850085');
});

test('начальный экран: подпись, справка, тема запоминается', async ({ page }) => {
  await open(page);
  await expect(page.locator('.credit')).toHaveText('by danny');
  await page.getByRole('button', { name: 'Как загрузить в Sauda' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Тема/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
