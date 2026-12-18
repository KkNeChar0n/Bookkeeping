import { db, nowTs, type AnnualArchiveRow } from '../db/db';
import { todayStr } from '../lib/format';
import { parseAnnualSnapshot, readLedgerSnapshot, type LedgerSnapshot } from './ledgerSnapshot';

function datedMonths(data: LedgerSnapshot): string[] {
  return [
    ...data.transactions.map((row) => row.date.slice(0, 7)),
    ...data.budgetSnapshots.map((row) => row.date.slice(0, 7)),
    ...data.budgetDetails.map((row) => row.month),
    ...data.savingsActuals.map((row) => row.month),
    ...data.savingsEntries.map((row) => row.month),
    ...data.savingsLogs.map((row) => row.month),
    ...data.consumptionBudgets.map((row) => row.month),
    ...data.fundSavingsSnapshots.map((row) => row.month),
    ...(data.bookkeepingStart ? [data.bookkeepingStart.startDate.slice(0, 7)] : []),
  ];
}

function partition(data: LedgerSnapshot, year: number): LedgerSnapshot {
  const cutoff = String(year + 1) + '-01';
  const isOld = (month: string) => month.slice(0, 7) < cutoff;
  if (data.bookkeepingStart && !isOld(data.bookkeepingStart.startDate)) throw new Error('不能归档起账之前的年份');
  const transactions = data.transactions.filter((row) => isOld(row.date));
  const budgetDetails = data.budgetDetails.filter((row) => isOld(row.month));
  const groups = new Set(transactions.flatMap((row) => row.transferGroupId ? [row.transferGroupId] : []));
  if (data.transactions.some((row) => !isOld(row.date) && row.transferGroupId && groups.has(row.transferGroupId))) {
    throw new Error('存在跨年关联的转账，请核对日期后再结转');
  }
  const budgetPair = (row: LedgerSnapshot['budgetDetails'][number]) =>
    JSON.stringify([[row.cardId, row.peerCardId].sort(), row.createdAt, row.amount]);
  const paired = (row: LedgerSnapshot['budgetDetails'][number]) =>
    !!row.peerCardId && (row.kind === 'OUT' || row.kind === 'TRANSFER_IN');
  const oldPairs = new Set(budgetDetails.filter(paired).map(budgetPair));
  if (data.budgetDetails.some((row) => !isOld(row.month) && paired(row) && oldPairs.has(budgetPair(row)))) {
    throw new Error('存在跨年关联的预算调拨，请核对月份后再结转');
  }
  const snapshots = new Map(data.budgetSnapshots.map((row) => [row.id, row.date]));
  if (data.budgetLines.some((row) => !snapshots.has(row.snapshotId))) throw new Error('存在缺少日期的预算记录');
  return {
    cards: data.cards,
    categories: data.categories,
    transactions,
    budgetDetails,
    budgetSnapshots: data.budgetSnapshots.filter((row) => isOld(row.date)),
    budgetLines: data.budgetLines.filter((row) => isOld(snapshots.get(row.snapshotId)!)),
    savingsActuals: data.savingsActuals.filter((row) => isOld(row.month)),
    savingsEntries: data.savingsEntries.filter((row) => isOld(row.month)),
    savingsLogs: data.savingsLogs.filter((row) => isOld(row.month)),
    initialBalanceLogs: data.initialBalanceLogs,
    consumptionBudgets: data.consumptionBudgets.filter((row) => isOld(row.month)),
    fundSavingsSnapshots: data.fundSavingsSnapshots.filter((row) => isOld(row.month)),
    bookkeepingStart: data.bookkeepingStart,
  };
}

function yearOf(value: string): number {
  return Number(value.slice(0, 4));
}

function firstRecordedYear(data: LedgerSnapshot, year: number): number {
  const financialCards = data.cards.filter((card) => card.type === 'SAVINGS' && card.initialBalance !== 0);
  const openingYears = [...financialCards, ...data.initialBalanceLogs].map((row) => new Date(row.createdAt).getFullYear());
  return [...datedMonths(data).map(yearOf), ...openingYears]
    .filter((value) => Number.isInteger(value) && value >= 2000)
    .reduce((first, value) => Math.min(first, value), year);
}

async function archiveYear(data: LedgerSnapshot, firstYear: number, year: number) {
  const old = partition(data, year);
  const now = nowTs();
  const archive: AnnualArchiveRow = {
    version: 1, firstYear, year, createdAt: now,
    snapshot: JSON.stringify(old),
  };
  parseAnnualSnapshot(archive);
  await db.annualArchives.add(archive);
  await Promise.all([
    db.transactions.bulkDelete(old.transactions.map((row) => row.id)),
    db.budgetSnapshots.bulkDelete(old.budgetSnapshots.map((row) => row.id)),
    db.budgetLines.bulkDelete(old.budgetLines.map((row) => row.id)),
    db.budgetDetails.bulkDelete(old.budgetDetails.map((row) => row.id)),
    db.savingsActuals.bulkDelete(old.savingsActuals.map((row) => row.id)),
    db.savingsEntries.bulkDelete(old.savingsEntries.map((row) => row.id)),
    db.savingsLogs.bulkDelete(old.savingsLogs.map((row) => row.id)),
    db.initialBalanceLogs.clear(),
    db.consumptionBudgets.bulkDelete(old.consumptionBudgets.map((row) => row.id)),
    db.fundSavingsSnapshots.bulkDelete(old.fundSavingsSnapshots.map((row) => row.month)),
    db.cards.toCollection().modify({ initialBalance: 0 }),
  ]);
  await db.bookkeepingStart.put({
    id: 'active', startDate: String(year + 1) + '-01-01', createdAt: now, manualOpening: true,
    openingSavings: [], annualOpening: { automatic: true },
  });
}

export const annualLedgerService = {
  /** Called at startup and on a local calendar change, before the new year is shown. */
  async ensureCurrentYear(today = todayStr()): Promise<boolean> {
    const currentYear = yearOf(today);
    return db.transaction('rw', db.tables, async () => {
      const [start, last] = await Promise.all([
        db.bookkeepingStart.get('active'), db.annualArchives.orderBy('year').last(),
      ]);
      const startYear = start ? yearOf(start.startDate) : 0;
      const lastArchivedYear = last?.year ?? 0;
      if (startYear >= currentYear || lastArchivedYear >= currentYear - 1) return false;

      if (!last && !start?.annualOpening) {
        const data = await readLedgerSnapshot();
        const firstYear = firstRecordedYear(data, currentYear);
        if (firstYear >= currentYear) return false;
        // A legacy ledger can contain more than one unclosed year. Keep its
        // original cumulative scope in one snapshot with a view for each year.
        await archiveYear(data, firstYear, currentYear - 1);
        return true;
      }

      const activeYear = Math.max(startYear, lastArchivedYear + 1);
      for (let year = activeYear; year < currentYear; year++) {
        await archiveYear(await readLedgerSnapshot(), year, year);
      }
      return true;
    });
  },

  async list(today = todayStr()) {
    return db.transaction('r', [db.bookkeepingStart, db.annualArchives], async () => {
      const [start, rows] = await Promise.all([db.bookkeepingStart.get('active'), db.annualArchives.toArray()]);
      const archives = rows.flatMap(({ year, firstYear }) =>
        Array.from({ length: year - firstYear + 1 }, (_, index) => firstYear + index)).sort((a, b) => b - a);
      const currentYear = yearOf(today);
      const startYear = start ? yearOf(start.startDate) : 0;
      const activeYear = Math.max(currentYear, startYear, (archives[0] ?? 0) + 1);
      return { archives, activeYear };
    });
  },

  async archive(year: number): Promise<AnnualArchiveRow | undefined> {
    const row = await db.annualArchives.where('year').aboveOrEqual(year).first();
    return row && row.firstYear <= year ? row : undefined;
  },
};
