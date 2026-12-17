import type { LedgerReader } from './ledgerReader';
import { db } from '../db/db';
import { budgetPlanService } from './budgetPlan.service';
import { savingsActualService } from './savingsActual.service';
import { fromCents } from '../domain/money';
import { getBookkeepingStart } from './bookkeepingScope';

export interface SavingsSummaryRow {
  cardId: string;
  cardName: string;
  month: string;
  actual: string | null; // 真实储蓄额（该月未填则 null）
  expected: string; // 预期余额（截至该月）
  diff: string | null; // 实际 − 预期
  isFundCash: boolean;
}

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export const savingsSummaryService = {
  async list(reader: LedgerReader = db): Promise<SavingsSummaryRow[]> {
    const savings = (await reader.cards.toArray())
      .filter((c) => c.type === 'SAVINGS')
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);

    const rows: SavingsSummaryRow[] = [];
    for (const c of savings) {
      const latest = await savingsActualService.latest(c.id, reader);
      const month = latest?.month ?? thisMonth();
      const expectedC = await budgetPlanService.expectedBalance(c.id, month, reader);
      rows.push({
        cardId: c.id,
        cardName: c.name,
        month,
        actual: latest ? fromCents(latest.amount) : null,
        expected: fromCents(expectedC),
        diff: latest ? fromCents(latest.amount - expectedC) : null,
        isFundCash: c.isFundCash === 1,
      });
    }
    return rows;
  },

  /** 截至 refMonth 的储蓄实际 vs 预期（受统计日期控制） */
  async listAsOf(refMonth: string, reader: LedgerReader = db): Promise<SavingsSummaryRow[]> {
    const start = await getBookkeepingStart(reader);
    if (start && refMonth < start.startDate.slice(0, 7)) return [];
    const savings = (await reader.cards.toArray())
      .filter((c) => c.type === 'SAVINGS')
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);

    const rows: SavingsSummaryRow[] = [];
    for (const c of savings) {
      const bal = await savingsActualService.balanceAsOf(c.id, refMonth, reader);
      const expectedC = await budgetPlanService.expectedBalance(c.id, refMonth, reader);
      rows.push({
        cardId: c.id,
        cardName: c.name,
        month: bal?.month ?? refMonth,
        actual: bal ? fromCents(bal.amount) : null,
        expected: fromCents(expectedC),
        diff: bal ? fromCents(bal.amount - expectedC) : null,
        isFundCash: c.isFundCash === 1,
      });
    }
    return rows;
  },
};
