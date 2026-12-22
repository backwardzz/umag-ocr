import type { CatalogIndex } from '../core/catalog';
import { summarize, money, type DocEntry } from './model';
import { IconAlert, IconCheck, IconX } from './Icons';
import { Wave } from './Wave';

/** Волна по карточке — когда распознавание закончилось */
const justRead = (prev: string, next: string) => prev === 'busy' && next !== 'busy';

interface Props {
  docs: DocEntry[];
  selected?: string;
  catalog?: CatalogIndex;
  onSelect: (id: string) => void;
  /** Отменить распознавание и убрать фото (пока оно в очереди или в работе) */
  onCancel: (id: string) => void;
}

export function DocList({ docs, selected, catalog, onSelect, onCancel }: Props) {
  return (
    <ul className="doclist">
      {docs.map((d) => {
        const s = d.doc ? summarize(d.doc, catalog) : undefined;
        const dup = !!d.doc?.issues.some((x) => x.kind === 'duplicate');
        const ok = s && !dup && s.errors === 0 && s.totalsOk !== false && s.missingBarcode === 0;
        const why = !s ? '' : dup ? 'Повтор уже загруженной накладной' : ok ? 'Готово к выгрузке' : s.errors ? `${s.errors} строк с ошибками` : s.missingBarcode ? `${s.missingBarcode} без штрихкода` : 'Не сходится с итогом';
        const busy = d.status === 'queued' || d.status === 'processing';
        return (
          <li key={d.id} className="doclist__item">
            <Wave state={busy ? 'busy' : d.status} when={justRead} tone={ok ? 'ok' : 'bad'}>
            <button type="button" className={`doccard ${selected === d.id ? 'doccard--active' : ''} ${busy ? 'doccard--busy' : ''}`} onClick={() => onSelect(d.id)}>
              <img className="doccard__thumb" src={d.fileUrl} alt="" />
              <span className="doccard__body">
                <span className="doccard__title">{d.doc?.supplier ?? (d.status === 'done' ? 'Поставщик не определён' : d.fileName)}</span>
                {d.status === 'queued' && <span className="doccard__meta">В очереди…</span>}
                {d.status === 'processing' && (
                  <>
                    <span className="doccard__meta">{d.stage ?? 'Обработка'} · {Math.round(d.progress * 100)}%</span>
                    <span className="progress"><span style={{ width: `${Math.round(d.progress * 100)}%` }} /></span>
                  </>
                )}
                {d.status === 'error' && <span className="doccard__meta doccard__meta--err">Ошибка: {d.error}</span>}
                {s && d.doc && (
                  <span className="doccard__meta">
                    {d.pendingPages?.length ? 'Ждёт лист · ' : ''}{dup ? 'Повтор · ' : ''}{d.doc.number ? `№ ${d.doc.number} · ` : ''}{d.doc.pages ? `${d.doc.pages} стр. · ` : ''}{s.rows} поз. · {money(s.sum)} ₸
                  </span>
                )}
              </span>
              {s && (
                <span className={`doccard__status ${ok ? 'is-ok' : s.errors || dup ? 'is-err' : 'is-warn'}`} title={why}>
                  {ok ? <IconCheck /> : <IconAlert />}
                </span>
              )}
            </button>
            </Wave>
            {busy && (
              <button type="button" className="doccard__cancel" onClick={() => onCancel(d.id)}
                title="Отменить распознавание и убрать фото" aria-label={`Отменить распознавание: ${d.fileName}`}>
                <IconX />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
