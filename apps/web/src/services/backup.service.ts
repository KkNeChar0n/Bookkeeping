import {
  db,
  type AnnualArchiveRow,
  type BudgetDetailRow,
  type BudgetLineRow,
  type BudgetSnapshotRow,
  type BookkeepingStartRow,
  type CardRow,
  type CategoryRow,
  type ConsumptionBudgetRow,
  type InitialBalanceLogRow,
  type FundPrincipalLogRow,
  type FundMonthSnapshotRow,
  type FundSavingsSnapshotRow,
  type LegacyFundContributionRow,
  type LegacyFundSnapshotRow,
  type LedgerArchiveRow,
  type SavingsActualRow,
  type SavingsEntryRow,
  type SavingsLogRow,
  type SpendQuotaRow,
  type TransactionRow,
} from '../db/db';
import { VIRTUAL_CONSUMPTION_CARD_ID, VIRTUAL_CONSUMPTION_CARD_NAME } from '../domain/consumption';
import { buildOrphanCleanupPlan } from '../domain/orphanCleanup';
import { aggregateLegacyFundSavings, isValidMonth } from '../domain/fundSavings';
import { parseAnnualSnapshot, readLedgerSnapshot } from './ledgerSnapshot';

type LegacyConsumptionBudgetRow = ConsumptionBudgetRow & { consumptionCardId?: string };
type LegacyBackupCardRow = Omit<CardRow, 'isFundCash'> & {
  isFundCash?: unknown;
  savingsPurpose?: 'FUND_POOL';
};
interface LegacyAssetTransferRow {
  id: string;
  date: string;
  sourceCardId: string;
  targetKind: 'SAVINGS' | 'FUND_PRINCIPAL';
  targetCardId: string;
  amount: number;
  savingsApplied?: number;
  principalApplied: number;
  note: string | null;
  createdAt: number;
}

export interface BackupData {
  app: 'bookkeeping';
  version: number;
  exportedAt: string;
  cards: LegacyBackupCardRow[];
  budgetSnapshots: BudgetSnapshotRow[];
  budgetLines: BudgetLineRow[];
  transactions: TransactionRow[];
  budgetDetails?: BudgetDetailRow[];
  savingsActuals?: SavingsActualRow[];
  spendQuotas?: SpendQuotaRow[];
  categories?: CategoryRow[];
  savingsEntries?: SavingsEntryRow[];
  savingsLogs?: SavingsLogRow[];
  initialBalanceLogs?: InitialBalanceLogRow[];
  assetTransfers?: LegacyAssetTransferRow[];
  fundPrincipalLogs?: FundPrincipalLogRow[];
  fundMonthSnapshots?: FundMonthSnapshotRow[];
  fundSavingsSnapshots?: FundSavingsSnapshotRow[];
  fundContributions?: LegacyFundContributionRow[];
  fundSnapshots?: LegacyFundSnapshotRow[];
  consumptionBudgets?: LegacyConsumptionBudgetRow[];
  bookkeepingStart?: BookkeepingStartRow | null;
  ledgerArchives?: LedgerArchiveRow[];
  annualArchives?: AnnualArchiveRow[];
}

export interface NormalizedBackupData extends Omit<
  BackupData,
  | 'cards'
  | 'consumptionBudgets'
  | 'spendQuotas'
  | 'fundContributions'
  | 'fundSnapshots'
  | 'assetTransfers'
  | 'fundPrincipalLogs'
  | 'fundMonthSnapshots'
  | 'fundSavingsSnapshots'
  | 'bookkeepingStart'
  | 'ledgerArchives'
  | 'annualArchives'
> {
  cards: CardRow[];
  consumptionBudgets: ConsumptionBudgetRow[];
  fundSavingsSnapshots: FundSavingsSnapshotRow[];
  bookkeepingStart: BookkeepingStartRow | null;
  ledgerArchives: LedgerArchiveRow[];
  annualArchives: AnnualArchiveRow[];
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeAnnualOpening(value: unknown): BookkeepingStartRow['annualOpening'] {
  if (value === undefined) return undefined;
  if (value && typeof value === 'object') {
    const raw = value as Record<string, unknown>;
    if (raw.automatic === true && raw.fundMarketValue === undefined) return { automatic: true };
    if (raw.automatic === undefined && isNonnegativeInteger(raw.fundMarketValue)) {
      return { fundMarketValue: raw.fundMarketValue };
    }
  }
  throw new Error('备份中的年度期初不正确');
}

/** Never silently discard a damaged boundary: that could reactivate archived consumption. */
function normalizeBookkeepingStart(value: unknown): BookkeepingStartRow | null {
  if (value == null) return null;
  if (typeof value !== 'object') throw new Error('备份中的起账信息不正确');
  const row = value as BookkeepingStartRow;
  const opening = normalizeAnnualOpening(row.annualOpening);
  if (
    row.id !== 'active' ||
    !isCalendarDate(row.startDate) ||
    !isNonnegativeInteger(row.createdAt) ||
    (row.openingFundPrepaid !== undefined && !isNonnegativeInteger(row.openingFundPrepaid)) ||
    (row.openingFundMarketValue !== undefined && !isNonnegativeInteger(row.openingFundMarketValue)) ||
    !Array.isArray(row.openingSavings) ||
    (row.manualOpening !== undefined && row.manualOpening !== true) ||
    (row.fundOpeningConfirmed !== undefined && typeof row.fundOpeningConfirmed !== 'boolean') ||
    (row.fundOpeningConfirmed !== undefined && row.manualOpening !== true) ||
    (row.consumptionHistory !== undefined && (row.consumptionHistory !== true || row.manualOpening !== true)) ||
    (opening && (!row.startDate.endsWith('-01-01') || row.manualOpening !== true || row.consumptionHistory === true ||
      ('automatic' in opening && row.openingSavings.length > 0))) ||
    (row.manualOpening === true && !row.startDate.endsWith('-01'))
  ) throw new Error('备份中的起账信息不正确');
  const ids = new Set<string>();
  const openingSavings = row.openingSavings.map((entry) => {
    if (
      !entry || typeof entry.cardId !== 'string' || !entry.cardId.trim() ||
      ids.has(entry.cardId) || !(opening ? Number.isSafeInteger(entry.amount) : isNonnegativeInteger(entry.amount))
    ) throw new Error('备份中的起账储蓄信息不正确');
    ids.add(entry.cardId);
    return { cardId: entry.cardId, amount: entry.amount };
  });
  return {
    id: 'active', startDate: row.startDate, createdAt: row.createdAt,
    openingSavings,
    ...(row.openingFundPrepaid !== undefined ? { openingFundPrepaid: row.openingFundPrepaid } : {}),
    ...(row.openingFundMarketValue !== undefined ? { openingFundMarketValue: row.openingFundMarketValue } : {}),
    ...(row.manualOpening ? { manualOpening: true as const } : {}),
    ...(row.fundOpeningConfirmed !== undefined ? { fundOpeningConfirmed: row.fundOpeningConfirmed } : {}),
    ...(row.consumptionHistory ? { consumptionHistory: true as const } : {}),
    ...(opening ? { annualOpening: opening } : {}),
  };
}

function normalizeAnnualArchives(value: unknown, start: BookkeepingStartRow | null): AnnualArchiveRow[] {
  if (value === undefined) value = [];
  if (!Array.isArray(value)) throw new Error('年度归档格式不正确');
  const rows = value.map((entry): AnnualArchiveRow => {
    const row = entry as AnnualArchiveRow;
    if (!row || row.version !== 1 || !Number.isInteger(row.firstYear) || !Number.isInteger(row.year)
      || row.firstYear < 2000 || row.year > 9998 || row.firstYear > row.year
      || !isNonnegativeInteger(row.createdAt) || typeof row.snapshot !== 'string') {
      throw new Error('年度归档格式不正确');
    }
    const snapshot = parseAnnualSnapshot(row);
    const snapshotStart = normalizeBookkeepingStart(snapshot.bookkeepingStart);
    if (snapshotStart && snapshotStart.startDate.slice(0, 4) > String(row.year)) {
      throw new Error('年度归档的起账日期不正确');
    }
    if (snapshotStart?.annualOpening && (row.firstYear !== row.year ||
      snapshotStart.startDate.slice(0, 4) !== String(row.year))) throw new Error('年度期初与归档年份不一致');
    return { version: 1, year: row.year, firstYear: row.firstYear, createdAt: row.createdAt, snapshot: row.snapshot };
  }).sort((a, b) => a.year - b.year);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i - 1].year >= rows[i].firstYear) throw new Error('年度归档的年份重复');
  }
  const latest = rows[rows.length - 1];
  if (start?.annualOpening && (!latest || Number(start.startDate.slice(0, 4)) !== latest.year + 1)) {
    throw new Error('当前年度与归档的年份不一致');
  }
  return rows;
}

function normalizeLedgerArchives(value: unknown): LedgerArchiveRow[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('备份中的旧账归档不正确');
  const ids = new Set<string>();
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('备份中的旧账归档不正确');
    const row = entry as LedgerArchiveRow;
    if (
      typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id) ||
      !isNonnegativeInteger(row.createdAt) || !isCalendarDate(row.startDate) ||
      typeof row.backup !== 'string'
    ) throw new Error('备份中的旧账归档不正确');
    let archived: BackupData;
    try { archived = JSON.parse(row.backup) as BackupData; }
    catch { throw new Error('备份中的旧账归档文件损坏'); }
    if (
      archived?.app !== 'bookkeeping' || !Array.isArray(archived.cards) ||
      !Array.isArray(archived.transactions) ||
      (archived.ledgerArchives !== undefined &&
        (!Array.isArray(archived.ledgerArchives) || archived.ledgerArchives.length > 0))
    ) throw new Error('备份中的旧账归档格式不正确或包含嵌套归档');
    normalizeBookkeepingStart(archived.bookkeepingStart);
    ids.add(row.id);
    return { id: row.id, createdAt: row.createdAt, startDate: row.startDate, backup: row.backup };
  });
}

function virtualCard(): CardRow {
  return {
    id: VIRTUAL_CONSUMPTION_CARD_ID,
    name: VIRTUAL_CONSUMPTION_CARD_NAME,
    type: 'SPEND',
    initialBalance: 0,
    isDefault: 0,
    sortOrder: -1,
    createdAt: 0,
  };
}

function normalizeCard(row: LegacyBackupCardRow): CardRow {
  const { isFundCash, savingsPurpose, ...card } = row;
  const marked =
    card.type === 'SAVINGS' &&
    card.initialBalance === 0 &&
    (isFundCash === 1 || savingsPurpose === 'FUND_POOL');
  return { ...card, ...(marked ? { isFundCash: 1 as const } : {}) };
}

/** Normalize old backups before writing them into the already-upgraded database. */
export function normalizeBackupData(data: BackupData): NormalizedBackupData {
  const bookkeepingStart = normalizeBookkeepingStart(data.bookkeepingStart);
  const ledgerArchives = normalizeLedgerArchives(data.ledgerArchives);
  const annualArchives = normalizeAnnualArchives(data.annualArchives, bookkeepingStart);
  if (bookkeepingStart?.annualOpening) {
    const startMonth = bookkeepingStart.startDate.slice(0, 7);
    const months = [
      ...data.transactions.map((row) => row.date.slice(0, 7)),
      ...data.budgetSnapshots.map((row) => row.date.slice(0, 7)),
      ...(data.budgetDetails ?? []).map((row) => row.month),
      ...(data.savingsActuals ?? []).map((row) => row.month),
      ...(data.savingsEntries ?? []).map((row) => row.month),
      ...(data.savingsLogs ?? []).map((row) => row.month),
      ...(data.consumptionBudgets ?? []).map((row) => row.month),
      ...(data.fundSavingsSnapshots ?? []).map((row) => row.month),
    ];
    if (months.some((month) => !isValidMonth(month) || month < startMonth)) throw new Error('当前账本含有已归档或无效月份');
  }
  const oldSpendIds = new Set(
    data.cards.filter((card) => card.type === 'SPEND').map((card) => card.id),
  );
  const savings = data.cards
    .filter((card) => card.type === 'SAVINGS')
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  const funder = savings.find((card) => card.isDefault) ?? savings[0];
  const aggregated = new Map<string, ConsumptionBudgetRow>();
  const monthsWithBudget = new Set<string>();

  for (const row of data.consumptionBudgets ?? []) {
    monthsWithBudget.add(row.month);
    const key = `${row.savingsCardId}|${row.month}`;
    const found = aggregated.get(key);
    if (found) {
      found.amount += row.amount;
      found.updatedAt = Math.max(found.updatedAt, row.updatedAt);
    } else {
      aggregated.set(key, {
        id: row.id,
        savingsCardId: row.savingsCardId,
        month: row.month,
        amount: row.amount,
        updatedAt: row.updatedAt,
      });
    }
  }

  if (funder) {
    const fallbackByMonth = new Map<string, { amount: number; updatedAt: number }>();
    for (const row of data.spendQuotas ?? []) {
      if (monthsWithBudget.has(row.month)) continue;
      const found = fallbackByMonth.get(row.month) ?? { amount: 0, updatedAt: 0 };
      found.amount += row.amount;
      found.updatedAt = Math.max(found.updatedAt, row.updatedAt);
      fallbackByMonth.set(row.month, found);
    }
    for (const [month, value] of fallbackByMonth) {
      aggregated.set(`${funder.id}|${month}`, {
        id: crypto.randomUUID(),
        savingsCardId: funder.id,
        month,
        amount: value.amount,
        updatedAt: value.updatedAt,
      });
    }
  }

  const normalized = {
    app: 'bookkeeping' as const,
    version: 15,
    exportedAt: data.exportedAt,
    cards: [
      ...data.cards.filter((card) => card.type !== 'SPEND').map(normalizeCard),
      virtualCard(),
    ],
    budgetSnapshots: data.budgetSnapshots ?? [],
    budgetLines: data.budgetLines ?? [],
    transactions: (data.transactions ?? []).map((row) => {
      const { archivedForReconciliation, ...transaction } = row;
      return {
        ...transaction,
        ...(oldSpendIds.has(row.cardId) && row.cardId !== VIRTUAL_CONSUMPTION_CARD_ID
          ? { cardId: VIRTUAL_CONSUMPTION_CARD_ID } : {}),
        ...(archivedForReconciliation === true ? { archivedForReconciliation: true } : {}),
      };
    }),
    budgetDetails: data.budgetDetails ?? [],
    savingsActuals: data.savingsActuals ?? [],
    categories: data.categories ?? [],
    savingsEntries: data.savingsEntries ?? [],
    savingsLogs: data.savingsLogs ?? [],
    initialBalanceLogs: data.initialBalanceLogs ?? [],
    fundPrincipalLogs: data.fundPrincipalLogs ?? [],
    fundMonthSnapshots: data.fundMonthSnapshots ?? [],
    consumptionBudgets: [...aggregated.values()],
  };
  const plan = buildOrphanCleanupPlan({
    cards: normalized.cards,
    budgetSnapshots: normalized.budgetSnapshots,
    budgetLines: normalized.budgetLines,
    transactions: normalized.transactions,
    budgetDetails: normalized.budgetDetails ?? [],
    savingsActuals: normalized.savingsActuals ?? [],
    savingsEntries: normalized.savingsEntries ?? [],
    savingsLogs: normalized.savingsLogs ?? [],
    initialBalanceLogs: normalized.initialBalanceLogs ?? [],
    consumptionBudgets: normalized.consumptionBudgets,
    fundContributions: data.fundContributions ?? [],
    fundSnapshots: data.fundSnapshots ?? [],
  });
  const keep = <T extends { id: string }>(rows: T[], deletedIds: string[]) => {
    const deleted = new Set(deletedIds);
    return rows.filter((row) => !deleted.has(row.id));
  };
  const validContributions = keep(data.fundContributions ?? [], plan.fundContributionIds);
  const validSnapshots = keep(data.fundSnapshots ?? [], plan.fundSnapshotIds);
  const contributionsByFund = new Map<string, number>();
  for (const row of validContributions) {
    contributionsByFund.set(
      row.fundCardId,
      (contributionsByFund.get(row.fundCardId) ?? 0) + row.amount,
    );
  }
  const latestSnapshotByFund = new Map<string, LegacyFundSnapshotRow>();
  for (const row of validSnapshots) {
    const current = latestSnapshotByFund.get(row.fundCardId);
    if (
      !current ||
      row.month > current.month ||
      (row.month === current.month && row.updatedAt > current.updatedAt)
    ) {
      latestSnapshotByFund.set(row.fundCardId, row);
    }
  }
  const migratedCards: CardRow[] = normalized.cards.map((legacyCard) => {
    const card = { ...legacyCard };
    if (card.type !== 'FUND') return card;
    const latest = latestSnapshotByFund.get(card.id);
    return {
      ...card,
      fundPrincipal:
        (card.fundPrincipal ?? card.initialBalance) + (contributionsByFund.get(card.id) ?? 0),
      ...(latest ? { fundValue: latest.value } : {}),
    };
  });
  const cards: CardRow[] = migratedCards.map((card) => {
    if (card.isFundCash !== 1) return card;
    const hasBudgetData = (normalized.budgetDetails ?? []).some(
      (row) => row.cardId === card.id || row.peerCardId === card.id,
    ) || normalized.budgetLines.some((row) => row.cardId === card.id);
    const hasFundingData =
      (normalized.savingsEntries ?? []).some((row) => row.cardId === card.id) ||
      normalized.consumptionBudgets.some((row) => row.savingsCardId === card.id);
    if (!hasBudgetData && !hasFundingData) return card;
    const clean = { ...card };
    delete clean.isFundCash;
    return clean;
  });
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const legacyAssetTransfers = (data.assetTransfers ?? []).filter((row) => {
    const source = cardById.get(row.sourceCardId);
    const target = cardById.get(row.targetCardId);
    if (!source || source.type !== 'SAVINGS' || !target || row.amount <= 0) return false;
    return row.targetKind === 'SAVINGS'
      ? target.type === 'SAVINGS' && row.sourceCardId !== row.targetCardId
      : row.targetKind === 'FUND_PRINCIPAL' && target.type === 'FUND';
  });
  const savingsActuals = keep(normalized.savingsActuals ?? [], plan.savingsActualIds).map(
    (row) => ({
      ...row,
    }),
  );
  const actualByCardMonth = new Map(
    savingsActuals.map((row) => [`${row.cardId}|${row.month}`, row]),
  );
  for (const row of legacyAssetTransfers) {
    if (row.savingsApplied !== 1) continue;
    const actual = actualByCardMonth.get(`${row.sourceCardId}|${row.date.slice(0, 7)}`);
    if (actual) actual.amount += row.amount;
  }
  const snapshotByFundMonth = new Map<string, FundMonthSnapshotRow>();
  for (const row of normalized.fundMonthSnapshots) {
    if (
      cardById.get(row.fundCardId)?.type !== 'FUND' ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) ||
      !Number.isSafeInteger(row.principal) ||
      !Number.isSafeInteger(row.value) ||
      row.principal < 0 ||
      row.value < 0
    ) {
      continue;
    }
    const key = `${row.fundCardId}|${row.month}`;
    const found = snapshotByFundMonth.get(key);
    if (!found || row.updatedAt >= found.updatedAt) snapshotByFundMonth.set(key, { ...row });
  }
  if (data.version < 11 || !Array.isArray(data.fundMonthSnapshots)) {
    const exportedMonth = /^\d{4}-\d{2}/.exec(data.exportedAt)?.[0] ?? '1970-01';
    for (const card of cards.filter((row) => row.type === 'FUND')) {
      snapshotByFundMonth.set(`${card.id}|${exportedMonth}`, {
        id: crypto.randomUUID(),
        fundCardId: card.id,
        month: exportedMonth,
        principal: card.fundPrincipal ?? card.initialBalance,
        value: card.fundValue ?? card.initialBalance,
        updatedAt: Date.parse(data.exportedAt) || Date.now(),
      });
    }
  }
  const exportedMonth = /^\d{4}-\d{2}/.exec(data.exportedAt)?.[0] ?? '1970-01';
  const exportedAt = Date.parse(data.exportedAt) || Date.now();
  const suppliedFundSavings = new Map<string, FundSavingsSnapshotRow>();
  for (const row of data.fundSavingsSnapshots ?? []) {
    if (
      !isValidMonth(row.month) ||
      !Number.isSafeInteger(row.marketValue) ||
      (row.prepaid !== undefined && !Number.isSafeInteger(row.prepaid)) ||
      row.marketValue < 0 ||
      (row.prepaid !== undefined && row.prepaid < 0)
    ) {
      continue;
    }
    const { prepaid, netInvestment, flowBaseline, marketValueKnown, ...balance } = row;
    const hasFlowBaseline = flowBaseline === 1;
    const sanitized: FundSavingsSnapshotRow = {
      ...balance,
      ...(prepaid !== undefined ? { prepaid } : {}),
      ...(hasFlowBaseline
        ? { flowBaseline: 1 as const }
        : typeof netInvestment === 'number' && Number.isSafeInteger(netInvestment)
          ? { netInvestment }
          : {}),
      ...(marketValueKnown === false ? { marketValueKnown: false as const } : {}),
    };
    const found = suppliedFundSavings.get(row.month);
    if (!found || row.updatedAt >= found.updatedAt) suppliedFundSavings.set(row.month, sanitized);
  }
  const fundSavingsSnapshots = Array.isArray(data.fundSavingsSnapshots)
    ? [...suppliedFundSavings.values()]
    : aggregateLegacyFundSavings(
        cards.filter((card) => card.type === 'FUND'),
        [...snapshotByFundMonth.values()],
        exportedMonth,
        exportedAt,
      );
  const finalCards = cards.filter((card) => card.type !== 'FUND');
  const preliminary = {
    budgetLines: keep(normalized.budgetLines, plan.budgetLineIds),
    transactions: keep(normalized.transactions, plan.transactionIds),
    budgetDetails: keep(normalized.budgetDetails ?? [], plan.budgetDetailIds),
    savingsActuals,
    savingsEntries: keep(normalized.savingsEntries ?? [], plan.savingsEntryIds),
    savingsLogs: keep(normalized.savingsLogs ?? [], plan.savingsLogIds),
    initialBalanceLogs: keep(normalized.initialBalanceLogs ?? [], plan.initialBalanceLogIds),
    consumptionBudgets: keep(normalized.consumptionBudgets, plan.consumptionBudgetIds),
  };
  const finalPlan = buildOrphanCleanupPlan({
    cards: finalCards,
    budgetSnapshots: normalized.budgetSnapshots,
    ...preliminary,
    fundContributions: [],
    fundSnapshots: [],
  });
  return {
    app: 'bookkeeping',
    version: annualArchives.length ? 16 : 15,
    exportedAt: data.exportedAt,
    cards: finalCards,
    budgetSnapshots: normalized.budgetSnapshots,
    budgetLines: keep(preliminary.budgetLines, finalPlan.budgetLineIds),
    transactions: keep(preliminary.transactions, finalPlan.transactionIds),
    budgetDetails: keep(preliminary.budgetDetails, finalPlan.budgetDetailIds),
    savingsActuals: keep(preliminary.savingsActuals, finalPlan.savingsActualIds),
    categories: normalized.categories,
    savingsEntries: keep(preliminary.savingsEntries, finalPlan.savingsEntryIds),
    savingsLogs: keep(preliminary.savingsLogs, finalPlan.savingsLogIds),
    initialBalanceLogs: keep(preliminary.initialBalanceLogs, finalPlan.initialBalanceLogIds),
    consumptionBudgets: keep(preliminary.consumptionBudgets, finalPlan.consumptionBudgetIds),
    fundSavingsSnapshots,
    bookkeepingStart,
    ledgerArchives,
    annualArchives,
  };
}

export const backupService = {
  async exportAll(): Promise<NormalizedBackupData> {
    return db.transaction('r', db.tables, async () => {
      const [snapshot, ledgerArchives, annualArchives] = await Promise.all([
        readLedgerSnapshot(), db.ledgerArchives.toArray(), db.annualArchives.toArray(),
      ]);
      return {
        ...snapshot,
        app: 'bookkeeping',
        version: annualArchives.length ? 16 : 15,
        exportedAt: new Date().toISOString(),
        ledgerArchives,
        annualArchives,
      };
    });
  },

  async downloadBackup(): Promise<void> {
    const data = await this.exportAll();
    const stamp = data.exportedAt.slice(0, 19).replace(/[:T]/g, '-');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `记账备份-${stamp}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  },

  async importAll(input: BackupData): Promise<{ cards: number; transactions: number }> {
    if (input?.app !== 'bookkeeping' || !Array.isArray(input.cards)) {
      throw new Error('文件格式不正确，不是记账备份');
    }
    const data = normalizeBackupData(input);
    await db.transaction(
      'rw',
      [
        db.cards,
        db.budgetSnapshots,
        db.budgetLines,
        db.transactions,
        db.budgetDetails,
        db.savingsActuals,
        db.categories,
        db.savingsEntries,
        db.savingsLogs,
        db.initialBalanceLogs,
        db.consumptionBudgets,
        db.fundSavingsSnapshots,
        db.bookkeepingStart,
        db.ledgerArchives,
        db.annualArchives,
      ],
      async () => {
        await Promise.all([
          db.transactions.clear(),
          db.budgetLines.clear(),
          db.budgetSnapshots.clear(),
          db.cards.clear(),
          db.budgetDetails.clear(),
          db.savingsActuals.clear(),
          db.categories.clear(),
          db.savingsEntries.clear(),
          db.savingsLogs.clear(),
          db.initialBalanceLogs.clear(),
          db.consumptionBudgets.clear(),
          db.fundSavingsSnapshots.clear(),
          db.bookkeepingStart.clear(),
          db.ledgerArchives.clear(),
          db.annualArchives.clear(),
        ]);
        await db.cards.bulkAdd(data.cards);
        await db.budgetSnapshots.bulkAdd(data.budgetSnapshots);
        await db.budgetLines.bulkAdd(data.budgetLines);
        await db.transactions.bulkAdd(data.transactions);
        await db.budgetDetails.bulkAdd(data.budgetDetails ?? []);
        await db.savingsActuals.bulkAdd(data.savingsActuals ?? []);
        await db.categories.bulkAdd(data.categories ?? []);
        await db.savingsEntries.bulkAdd(data.savingsEntries ?? []);
        await db.savingsLogs.bulkAdd(data.savingsLogs ?? []);
        await db.initialBalanceLogs.bulkAdd(data.initialBalanceLogs ?? []);
        await db.consumptionBudgets.bulkAdd(data.consumptionBudgets);
        await db.fundSavingsSnapshots.bulkAdd(data.fundSavingsSnapshots);
        if (data.bookkeepingStart) await db.bookkeepingStart.put(data.bookkeepingStart);
        await db.ledgerArchives.bulkAdd(data.ledgerArchives);
        await db.annualArchives.bulkAdd(data.annualArchives);
      },
    );
    return {
      cards: data.cards.filter((card) => card.id !== VIRTUAL_CONSUMPTION_CARD_ID).length,
      transactions: data.transactions.length,
    };
  },

  async importFromFile(file: File) {
    return this.importAll(JSON.parse(await file.text()) as BackupData);
  },
};
