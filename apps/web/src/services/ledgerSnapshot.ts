import { db, type AnnualArchiveRow } from '../db/db';
import { isValidMonth } from '../domain/fundSavings';

export async function readLedgerSnapshot() {
  const [
    cards, categories, transactions, budgetSnapshots, budgetLines, budgetDetails, savingsActuals,
    savingsEntries, savingsLogs, initialBalanceLogs, consumptionBudgets, fundSavingsSnapshots,
    bookkeepingStart,
  ] = await Promise.all([
    db.cards.toArray(), db.categories.toArray(), db.transactions.toArray(), db.budgetSnapshots.toArray(),
    db.budgetLines.toArray(), db.budgetDetails.toArray(), db.savingsActuals.toArray(),
    db.savingsEntries.toArray(), db.savingsLogs.toArray(), db.initialBalanceLogs.toArray(),
    db.consumptionBudgets.toArray(), db.fundSavingsSnapshots.toArray(), db.bookkeepingStart.get('active'),
  ]);
  return {
    cards, categories, transactions, budgetSnapshots, budgetLines, budgetDetails, savingsActuals,
    savingsEntries, savingsLogs, initialBalanceLogs, consumptionBudgets, fundSavingsSnapshots,
    bookkeepingStart: bookkeepingStart ?? null,
  };
}

export type LedgerSnapshot = Awaited<ReturnType<typeof readLedgerSnapshot>>;

export function parseAnnualSnapshot(archive: AnnualArchiveRow): LedgerSnapshot {
  const invalid = () => new Error('年度归档的数据不完整或已损坏');
  let data: LedgerSnapshot;
  try {
    data = JSON.parse(archive.snapshot);
  } catch {
    throw invalid();
  }
  if (!data || typeof data !== 'object' || 'annualArchives' in data || 'ledgerArchives' in data) throw invalid();
  const tables = [
    data.cards, data.categories, data.transactions, data.budgetSnapshots, data.budgetLines,
    data.budgetDetails, data.savingsActuals, data.savingsEntries, data.savingsLogs,
    data.initialBalanceLogs, data.consumptionBudgets, data.fundSavingsSnapshots,
  ];
  for (const rows of tables) {
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== 'object')) throw invalid();
  }
  const identified = tables.slice(0, -1) as { id: string }[][];
  for (const rows of identified) {
    const keys = rows.map((row) => row.id);
    if (keys.some((id) => typeof id !== 'string' || !id) || new Set(keys).size !== keys.length) throw invalid();
  }
  const cards = new Set(data.cards.map((card) => card.id));
  const snapshots = new Set(data.budgetSnapshots.map((snapshot) => snapshot.id));
  const hasCard = (row: { cardId: string; peerCardId?: string | null }) =>
    cards.has(row.cardId) && (!row.peerCardId || cards.has(row.peerCardId));
  if ([
    ...data.transactions, ...data.budgetDetails, ...data.savingsActuals, ...data.savingsEntries,
    ...data.savingsLogs, ...data.initialBalanceLogs, ...data.budgetLines,
  ].some((row) => !hasCard(row))
    || data.consumptionBudgets.some((row) => !cards.has(row.savingsCardId))
    || data.budgetLines.some((row) => !snapshots.has(row.snapshotId))) throw invalid();
  const amounts = [
    ...data.cards.map((row) => row.initialBalance),
    ...data.budgetLines.flatMap((row) => [row.inAmount, row.outAmount]),
    ...data.savingsActuals.map((row) => row.amount),
    ...data.savingsEntries.map((row) => row.amount),
    ...data.savingsLogs.map((row) => row.amount),
    ...data.initialBalanceLogs.flatMap((row) => [row.previousAmount, row.amount]),
    ...data.transactions.map((row) => row.amount),
    ...data.budgetDetails.map((row) => row.amount),
    ...data.consumptionBudgets.map((row) => row.amount),
    ...data.fundSavingsSnapshots.map((row) => row.marketValue),
  ];
  if (!amounts.every(Number.isSafeInteger)) throw invalid();

  const last = String(archive.year) + '-12';
  const first = String(archive.firstYear) + '-01';
  const validPeriod = (month: unknown) => typeof month === 'string' && isValidMonth(month) && month >= first && month <= last;
  const dates = [...data.transactions, ...data.budgetSnapshots].map((row) => row.date);
  if (dates.some((date) => {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !validPeriod(date.slice(0, 7))) return true;
    const parsed = new Date(date + 'T00:00:00Z');
    return !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date;
  })) throw invalid();
  if ([
    ...data.budgetDetails, ...data.savingsActuals, ...data.savingsEntries, ...data.savingsLogs,
    ...data.consumptionBudgets, ...data.fundSavingsSnapshots,
  ].some((row) => !validPeriod(row.month))) throw invalid();
  if (new Set(data.fundSavingsSnapshots.map((row) => row.month)).size !== data.fundSavingsSnapshots.length) throw invalid();
  return data;
}
