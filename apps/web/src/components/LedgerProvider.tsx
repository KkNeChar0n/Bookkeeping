import { liveQuery } from 'dexie';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { db, type AnnualArchiveRow, type BookkeepingStartRow } from '../db/db';
import { todayStr } from '../lib/format';
import { annualLedgerService } from '../services/annualLedger.service';
import { ledgerGeneration } from '../services/bookkeepingScope';
import { archivedLedgerReader, type LedgerReader } from '../services/ledgerReader';
import { parseAnnualSnapshot } from '../services/ledgerSnapshot';

type LedgerView = {
  reader: LedgerReader;
  generation?: string;
  cacheKey?: string;
  archivedYear: number | null;
  year: number | null;
  latestDate: string | null;
  switchYear: (year: number | null) => void;
};

const LedgerContext = createContext<LedgerView>({
  reader: db, archivedYear: null, year: null, latestDate: null, switchYear: () => {},
});

export function useLedgerView() {
  return useContext(LedgerContext);
}

export function useLedgerDates() {
  const { year, latestDate } = useLedgerView();
  const minDate = year === null ? undefined : String(year) + '-01-01';
  const maxDate = year === null ? undefined : String(year) + '-12-31';
  const today = todayStr();
  const date = latestDate ?? (minDate && today < minDate ? minDate : maxDate && today > maxDate ? maxDate : today);
  return { date, minDate, maxDate, month: date.slice(0, 7),
    minMonth: minDate?.slice(0, 7), maxMonth: maxDate?.slice(0, 7) };
}

export function limitPeriod(value: string, min?: string, max?: string): string {
  if (min && value < min) return min;
  if (max && value > max) return max;
  return value;
}

export function LedgerProvider({ children }: { children: ReactNode }) {
  const [year, setYear] = useState<number | null>(null);
  const [start, setStart] = useState<BookkeepingStartRow | null>();
  const [archive, setArchive] = useState<{ year: number; row?: AnnualArchiveRow }>();
  const [error, setError] = useState('');

  useEffect(() => {
    const subscription = liveQuery(() => db.bookkeepingStart.get('active')).subscribe({
      next: (value) => setStart(value ?? null),
      error: () => setError('读取账本失败，请刷新后重试'),
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (year === null) return;
    const subscription = liveQuery(() => annualLedgerService.archive(year)).subscribe({
      next: (row) => setArchive({ year, row }),
      error: () => setError('读取年度归档失败'),
    });
    return () => subscription.unsubscribe();
  }, [year]);

  const archived = useMemo(() => {
    if (year === null || archive?.year !== year || !archive.row) return null;
    try {
      return { reader: archivedLedgerReader(parseAnnualSnapshot(archive.row)), error: '' };
    } catch {
      return { reader: db, error: '年度归档已损坏' };
    }
  }, [archive, year]);

  const generation = ledgerGeneration(start ?? undefined);
  const activeYear = start?.annualOpening ? Number(start.startDate.slice(0, 4)) : null;
  const cacheKey = year === null ? 'active/' + generation : 'archive/' + year + '/' + archive?.row?.createdAt;
  const errorMessage = error || archived?.error || (year !== null && archive?.year === year && !archive.row ? '找不到该年度的归档' : '');
  if (errorMessage) return (
    <div className="shell"><div className="app">
      <div className="warn" role="alert">{errorMessage}</div>
      {year !== null && <button className="mini" onClick={() => { setError(''); setYear(null); }}>返回当前账本</button>}
    </div></div>
  );
  if (start === undefined || (year !== null && !archived)) return <div className="shell"><div className="app">正在读取账本…</div></div>;

  return <LedgerContext.Provider value={{
    reader: archived?.reader ?? db, archivedYear: year, generation, cacheKey,
    year: year ?? activeYear, latestDate: year === null ? null : String(year) + '-12-31', switchYear: setYear,
  }}>{children}</LedgerContext.Provider>;
}
