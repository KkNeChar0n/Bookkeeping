import { db, nowTs, type AnnualArchiveRow } from '../db/db';
import { fromCents, toCents } from '../domain/money';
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

function latest<T extends { month: string }>(rows: T[]): T | undefined {
  return rows.sort((a, b) => b.month.localeCompare(a.month))[0];
}

function cents(value: string | undefined, label: string, nonnegative = false): number {
  const input = value?.trim() ?? '';
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(input)) throw new Error('请填写有效的' + label);
  const amount = toCents(input);
  if (!Number.isSafeInteger(amount) || (nonnegative && amount < 0)) throw new Error(label + '超出范围');
  return amount;
}

async function previewFrom(data: LedgerSnapshot, year: number, today: string) {
  const active = await db.annualArchives.orderBy('year').last();
  const currentYear = Number(today.slice(0, 4));
  const start = data.bookkeepingStart;
  const startYear = start ? Number(start.startDate.slice(0, 4)) : undefined;
  const earliest = datedMonths(data).reduce((min, month) => Math.min(min, Number(month.slice(0, 4))), year);
  const protectedYear = start?.annualOpening ? startYear : active ? active.year + 1 : undefined;
  if (!Number.isInteger(year) || year < 2000 || year > currentYear ||
    (protectedYear !== undefined && year !== protectedYear) || (startYear !== undefined && year < startYear)) {
    throw new Error('请选择当前账本可以结转的年份');
  }
  const archived = partition(data, year);
  const cutoff = String(year + 1) + '-01-01';
  const cards = data.cards.filter((card) => card.type === 'SAVINGS');
  const referenceStart = start?.startDate.slice(0, 7);
  const fund = latest(archived.fundSavingsSnapshots.filter((row) => !referenceStart || row.month >= referenceStart));
  const fundReference = fund
    ? { amount: fund.marketValueKnown === false ? null : fromCents(fund.marketValue), period: fund.month }
    : start?.annualOpening ? { amount: fromCents(start.annualOpening.fundMarketValue), period: start.startDate } : null;

  return {
    archived,
    firstYear: Math.max(protectedYear ?? earliest, 2000),
    version: JSON.stringify(data),
    year,
    cutoff,
    canConfirm: today >= cutoff,
    cards: cards.map((card) => {
      const balance = latest(archived.savingsActuals.filter((row) =>
        row.cardId === card.id && (!referenceStart || row.month >= referenceStart)));
      const opening = start?.annualOpening ? start.openingSavings.find((row) => row.cardId === card.id) : undefined;
      return {
        id: card.id, name: card.name, isFundCash: card.isFundCash === 1,
        reference: balance ? { amount: fromCents(balance.amount), period: balance.month }
          : opening && start ? { amount: fromCents(opening.amount), period: start.startDate } : null,
      };
    }),
    fundReference,
  };
}

type RolloverInput = {
  year: number;
  version: string;
  cards: { id: string; actual: string; budget?: string }[];
  fund: string;
};

export const annualLedgerService = {
  async list(today = todayStr()) {
    return db.transaction('r', db.tables, async () => {
      const [data, rows] = await Promise.all([readLedgerSnapshot(), db.annualArchives.toArray()]);
      const archives = rows.flatMap(({ year, firstYear }) =>
        Array.from({ length: year - firstYear + 1 }, (_, index) => firstYear + index)).sort((a, b) => b - a);
      const currentYear = Number(today.slice(0, 4));
      const active = data.bookkeepingStart?.annualOpening ? Number(data.bookkeepingStart.startDate.slice(0, 4))
        : archives.length ? archives[0] + 1 : null;
      const hasPast = datedMonths(data).some((month) => month < String(currentYear) + '-01');
      const start = Number(data.bookkeepingStart?.startDate.slice(0, 4) ?? 2000);
      const choices = active === null
        ? [...(hasPast && start < currentYear ? [currentYear - 1] : []), currentYear]
        : [active];
      const suggested = today.slice(5, 7) === '12' ? choices[choices.length - 1] : choices[0];
      return { archives, activeYear: active ?? suggested, choices, suggested };
    });
  },

  async preview(year: number, today = todayStr()) {
    return db.transaction('r', db.tables, async () => {
      const { archived, ...preview } = await previewFrom(await readLedgerSnapshot(), year, today);
      return preview;
    });
  },

  async archive(year: number): Promise<AnnualArchiveRow | undefined> {
    const row = await db.annualArchives.where('year').aboveOrEqual(year).first();
    return row && row.firstYear <= year ? row : undefined;
  },

  async close(input: RolloverInput, today = todayStr()) {
    return db.transaction('rw', db.tables, async () => {
      const data = await readLedgerSnapshot();
      const preview = await previewFrom(data, input.year, today);
      if (!preview.canConfirm) throw new Error('到新年的 1 月 1 日才可以确认结转');
      if (input.version !== preview.version) throw new Error('账目已有变动，请刷新预览后再确认');
      if (input.cards.length !== preview.cards.length) throw new Error('请核对所有储蓄卡的期初');
      const inputById = new Map(input.cards.map((entry) => [entry.id, entry]));
      const budgetById = new Map<string, number>();
      const openingSavings = preview.cards.map((card) => {
        const entry = inputById.get(card.id);
        if (!entry) throw new Error('请填写' + card.name + '的期初');
        if (!card.isFundCash) budgetById.set(card.id, cents(entry.budget, card.name + '预算期初'));
        return { cardId: card.id, amount: cents(entry.actual, card.name + '真实余额') };
      });
      const budgetTotal = [...budgetById.values()].reduce((total, amount) => total + amount, 0);
      const fundMarketValue = cents(input.fund, '基金期初市值', true);
      const actualTotal = openingSavings.reduce((total, row) => total + row.amount, fundMarketValue);
      if (![budgetTotal, actualTotal, actualTotal - budgetTotal].every(Number.isSafeInteger)) {
        throw new Error('期初合计超出范围');
      }
      const old = preview.archived;
      const now = nowTs();
      const archive: AnnualArchiveRow = {
        version: 1, year: input.year, firstYear: preview.firstYear, createdAt: now,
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
        db.cards.toCollection().modify((card) => {
          card.initialBalance = budgetById.get(card.id) ?? 0;
        }),
      ]);
      await db.bookkeepingStart.put({
        id: 'active', startDate: preview.cutoff, createdAt: now, manualOpening: true,
        openingSavings, annualOpening: { fundMarketValue },
      });
    });
  },
};
