import { liveQuery } from 'dexie';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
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
  checkedYear?: number;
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

const REVIEW_YEAR_KEY = 'bookkeeping-review-year';

function savedReviewYear(): number | null {
  try {
    const year = Number(sessionStorage.getItem(REVIEW_YEAR_KEY));
    return Number.isInteger(year) && year >= 2000 ? year : null;
  } catch {
    return null;
  }
}

export function LedgerProvider({ children }: { children: ReactNode }) {
  const [year, setYear] = useState(savedReviewYear);
  const [start, setStart] = useState<BookkeepingStartRow | null>();
  const [archive, setArchive] = useState<{ year: number; row?: AnnualArchiveRow }>();
  const [error, setError] = useState('');
  const [checkedYear, setCheckedYear] = useState<number>();
  const [rolloverError, setRolloverError] = useState('');
  const [retry, setRetry] = useState(0);

  const switchYear = useCallback((next: number | null) => {
    setYear(next);
    try {
      if (next === null) sessionStorage.removeItem(REVIEW_YEAR_KEY);
      else sessionStorage.setItem(REVIEW_YEAR_KEY, String(next));
    } catch {
      // Choosing a year works even with session storage disabled.
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let lastChecked: number | undefined;
    let disposed = false;
    let busy = false;

    const check = async () => {
      clearTimeout(timer);
      const now = new Date();
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = setTimeout(() => { void check(); }, midnight.getTime() - now.getTime() + 20);
      const civilYear = now.getFullYear();
      if (busy || lastChecked === civilYear) return;
      busy = true;
      setCheckedYear(undefined);
      setRolloverError('');
      try {
        await annualLedgerService.ensureCurrentYear();
        const current = await db.bookkeepingStart.get('active');
        if (disposed) return;
        lastChecked = civilYear;
        setStart(current ?? null);
        setCheckedYear(civilYear);
      } catch (e) {
        if (!disposed) setRolloverError(e instanceof Error ? e.message : '无法完成年度结转');
      } finally {
        busy = false;
      }
    };
    const resume = () => { if (!document.hidden) void check(); };
    void check();
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [retry]);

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
  const cacheKey = year === null ? 'active/' + generation + '/' + checkedYear : 'archive/' + year + '/' + archive?.row?.createdAt;
  const errorMessage = error || archived?.error || (year !== null && archive?.year === year && !archive.row ? '找不到该年度的归档' : '');
  if (rolloverError) return (
    <div className="shell"><div className="app">
      <div className="warn" role="alert">未能完成年度结转。{rolloverError}</div>
      <button className="mini mt" onClick={() => setRetry((value) => value + 1)}>重试</button>
    </div></div>
  );
  if (errorMessage) return (
    <div className="shell"><div className="app">
      <div className="warn" role="alert">{errorMessage}</div>
      {year !== null && <button className="mini" onClick={() => { setError(''); switchYear(null); }}>返回当前账本</button>}
    </div></div>
  );
  if (start === undefined || checkedYear === undefined || (year !== null && !archived)) {
    return <div className="shell"><div className="app">正在读取账本…</div></div>;
  }

  return <LedgerContext.Provider value={{
    reader: archived?.reader ?? db, archivedYear: year, generation, cacheKey, checkedYear,
    year: year ?? activeYear, latestDate: year === null ? null : String(year) + '-12-31', switchYear,
  }}>{children}</LedgerContext.Provider>;
}
