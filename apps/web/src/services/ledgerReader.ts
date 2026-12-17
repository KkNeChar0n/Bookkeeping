import type { IndexableType } from 'dexie';
import type { BookkeepingStartRow } from '../db/db';
import type { LedgerSnapshot } from './ledgerSnapshot';

interface ReadSelection<T> {
  toArray(): Promise<T[]>;
  first(): Promise<T | undefined>;
}

interface ReadTable<T> {
  get(key: string): Promise<T | undefined>;
  toArray(): Promise<T[]>;
  where(index: string): { equals(key: IndexableType): ReadSelection<T> };
}

type SnapshotTables = Omit<LedgerSnapshot, 'bookkeepingStart'>;
export type LedgerReader = {
  [K in keyof SnapshotTables]: ReadTable<SnapshotTables[K][number]>;
} & { bookkeepingStart: Pick<ReadTable<BookkeepingStartRow>, 'get'> };

function readTable<T extends object>(rows: T[], primary = 'id'): ReadTable<T> {
  const value = (row: T, key: string) => (row as Record<string, unknown>)[key];
  return {
    async toArray() { return rows.slice(); },
    async get(key) { return rows.find((row) => value(row, primary) === key); },
    where(index) {
      const fields = index.startsWith('[') ? index.slice(1, -1).split('+') : [index];
      return {
        equals(key) {
          const values = Array.isArray(key) ? key : [key];
          const matches = (row: T) => fields.every((field, i) => value(row, field) === values[i]);
          return {
            async toArray() { return rows.filter(matches); },
            async first() { return rows.find(matches); },
          };
        },
      };
    },
  };
}

export function archivedLedgerReader(snapshot: LedgerSnapshot): LedgerReader {
  return {
    cards: readTable(snapshot.cards),
    categories: readTable(snapshot.categories),
    transactions: readTable(snapshot.transactions),
    budgetSnapshots: readTable(snapshot.budgetSnapshots),
    budgetLines: readTable(snapshot.budgetLines),
    budgetDetails: readTable(snapshot.budgetDetails),
    savingsActuals: readTable(snapshot.savingsActuals),
    savingsEntries: readTable(snapshot.savingsEntries),
    savingsLogs: readTable(snapshot.savingsLogs),
    initialBalanceLogs: readTable(snapshot.initialBalanceLogs),
    consumptionBudgets: readTable(snapshot.consumptionBudgets),
    fundSavingsSnapshots: readTable(snapshot.fundSavingsSnapshots, 'month'),
    bookkeepingStart: { async get() { return snapshot.bookkeepingStart ?? undefined; } },
  };
}
