/**
 * Справочник «код поставщика → штрихкод Sauda». У многих поставщиков в накладной
 * свои внутренние коды (Мегаполис: 10002269, Сэт Кола: 168014), а Sauda ищет товар
 * по штрихкоду. Один раз вводим штрихкод — дальше он подставляется автоматически.
 * Хранится в браузере (localStorage); можно выгрузить/загрузить файлом.
 */
import { normalizeName } from './catalog';
import type { ParsedItem } from './types';

export interface MapEntry {
  barcode: string;
  /** Название из накладной — для удобного поиска в справочнике */
  name?: string;
  supplier?: string;
  /** Исправление (ключ «fix:»): название, введённое вручную, если такого товара нет в каталоге */
  title?: string;
  /** Исправление: код поставщика строки, в которой его сделали */
  code?: string;
  /** Исправление: штрихкод, напечатанный в накладной, вместо которого нужен barcode */
  from?: string;
  updated: string;
}

export type MappingStore = Record<string, MapEntry>;

const KEY = 'umag-ocr.mapping.v1';

export function supplierKey(supplierBin?: string, supplier?: string): string {
  return supplierBin || supplier || 'unknown';
}

export const mapKey = (supplier: string, code: string) => `${supplier}::${code}`;

/**
 * Ключ товара в справочнике: код поставщика, а если кодов в накладной нет
 * (MAYAN, Карлсберг Пепси) — нормализованное название с префиксом «name:».
 */
export function itemMapCode(it: { code?: string; name: string; invoiceName?: string }): string | undefined {
  if (it.code) return it.code;
  // по названию из накладной: name могло быть заменено названием из каталога
  const n = normalizeName(it.invoiceName ?? it.name);
  return n.length >= 4 ? `name:${n}` : undefined;
}

/** Исправления пользователя: «в накладной Silver, а подставился Blue» — важнее кода, каталога и штрихкода накладной */
export const FIX = 'fix:';

/** Как строка прочитана в накладной, до правок пользователя */
export const readNameOf = (it: ParsedItem) => it.readName ?? it.invoiceName ?? it.name;
export const readBarcodeOf = (it: ParsedItem) => it.readBarcode ?? it.ocrBarcode
  ?? (it.barcodeSource === 'invoice' ? it.altBarcode ?? it.barcode : undefined);

export const fixKey = (supplier: string, name: string, from?: string) => `${supplier}::${FIX}${normalizeName(name)}${from ? `|${from}` : ''}`;

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/**
 * Одно и то же название с точностью до ошибок OCR: слова совпадают попарно, в длинном слове допускается
 * одна чужая буква. «Silver» и «Sllver» — одно, «Silver» и «Blue» — разное. Числа должны совпадать точно.
 */
export function sameReading(a: string, b: string): boolean {
  const x = normalizeName(a).split(' ');
  const y = normalizeName(b).split(' ');
  return x.length === y.length && x.every((w, i) => w === y[i]
    || (w.length >= 5 && y[i].length >= 5 && !/\d/.test(w + y[i]) && distance(w, y[i]) <= 1));
}

export function loadMapping(): MappingStore {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as MappingStore) : {};
  } catch {
    return {};
  }
}

export function saveMapping(m: MappingStore): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(m));
    return true;
  } catch {
    return false;
  }
}

export function exportMappingJson(m: MappingStore): Blob {
  return new Blob([JSON.stringify({ version: 1, mapping: m }, null, 1)], { type: 'application/json' });
}

export function parseMappingJson(text: string): MappingStore {
  const data = JSON.parse(text);
  const m = data?.mapping ?? data;
  if (!m || typeof m !== 'object') throw new Error('Неверный формат файла справочника');
  const out: MappingStore = {};
  for (const [k, v] of Object.entries(m as Record<string, MapEntry>)) {
    if (v && typeof v.barcode === 'string' && k.includes('::')) out[k] = v;
  }
  return out;
}
