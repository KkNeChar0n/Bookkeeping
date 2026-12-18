import { db, type BookkeepingStartRow, type TransactionRow } from '../db/db';
import type { LedgerReader } from './ledgerReader';

/** A missing start is the legacy ledger, whose calculations must remain unchanged. */
export async function getBookkeepingStart(reader: LedgerReader = db): Promise<BookkeepingStartRow | null> {
  return (await reader.bookkeepingStart.get('active')) ?? null;
}

export function ledgerGeneration(start: BookkeepingStartRow | null | undefined): string {
  return start ? start.startDate + '/' + start.createdAt : 'initial';
}

/** Check the view and generation in the same transaction as the requested write. */
export async function withLedgerWrite<T>(
  generation: string | undefined, readOnly: boolean, write: () => Promise<T>, checkedYear?: number,
) {
  if (readOnly) throw new Error('历史账本只能查看');
  if (generation === undefined) return write();
  return db.transaction('rw', db.tables, async () => {
    if (checkedYear !== undefined && new Date().getFullYear() > checkedYear) {
      throw new Error('正在切换到新年度，请稍后重试');
    }
    if (generation !== ledgerGeneration(await getBookkeepingStart())) throw new Error('当前账本已切换，请刷新页面');
    return write();
  });
}

export function annualMonth(start: BookkeepingStartRow | null, month: string): boolean {
  return !start?.annualOpening || month.slice(0, 4) === start.startDate.slice(0, 4);
}

/** Current-year plans may be entered ahead of time. Archived dates stay immutable. */
export async function assertUnarchivedMonth(month: string): Promise<void> {
  const start = await getBookkeepingStart();
  const latest = await db.annualArchives.orderBy('year').last();
  const year = start?.annualOpening ? Number(start.startDate.slice(0, 4)) : latest ? latest.year + 1 : 0;
  if (year && month < String(year) + '-01') throw new Error('该年度已归档，只能查看');
}

/** Consumption history survives a manual asset restart only after it was preserved or restored. */
export function hasConsumptionHistory(start: BookkeepingStartRow | null): boolean {
  return start?.manualOpening === true && start.consumptionHistory === true;
}

export function isActiveConsumption(
  row: TransactionRow,
  start: BookkeepingStartRow | null,
): boolean {
  if (!start) return true;
  if (!annualMonth(start, row.date)) return false;
  if (hasConsumptionHistory(start)) return true;
  if (start.manualOpening) return row.date >= start.startDate;
  return !row.archivedForReconciliation && row.date >= start.startDate;
}

/** Consumption funding may still be maintained before the new asset ledger's start. */
export async function assertConsumptionMonth(month: string): Promise<void> {
  if (hasConsumptionHistory(await getBookkeepingStart())) {
    await assertUnarchivedMonth(month);
    return;
  }
  await assertActiveMonth(month);
}

/** Asset fields cannot re-open deleted historical months. */
export async function assertActiveMonth(month: string): Promise<void> {
  await assertUnarchivedMonth(month);
  const start = await getBookkeepingStart();
  if (start && month < start.startDate.slice(0, 7)) {
    throw new Error(`新账从 ${start.startDate} 起记录；此前资产账本已${start.manualOpening ? '删除' : '归档'}，${hasConsumptionHistory(start) ? '仅可维护历史消费资金，不能恢复旧资产记录' : '仅可查询历史消费'}。`);
  }
}
