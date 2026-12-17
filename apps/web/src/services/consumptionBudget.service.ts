import type { LedgerReader } from './ledgerReader';
import { db, newId, nowTs, type ConsumptionBudgetRow } from '../db/db';
import {
  allocateCarry,
  consumptionMonthTotals,
  VIRTUAL_CONSUMPTION_CARD_ID,
} from '../domain/consumption';
import { fromCents, toCents, type Cents } from '../domain/money';
import {
  annualMonth,
  assertConsumptionMonth,
  getBookkeepingStart,
  hasConsumptionHistory,
  isActiveConsumption,
} from './bookkeepingScope';

function prevMonth(month: string): string {
  const [year, value] = month.split('-').map(Number);
  const index = year * 12 + value - 2;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

function nextMonth(month: string): string {
  const [year, value] = month.split('-').map(Number);
  const index = year * 12 + value;
  return String(Math.floor(index / 12)) + '-' + String((index % 12) + 1).padStart(2, '0');
}

async function monthlyTotals(upTo: string, reader: LedgerReader = db) {
  const [budgets, excessRows, transactions, start, cards] = await Promise.all([
    reader.consumptionBudgets.toArray(),
    reader.savingsEntries.where('kind').equals('EXCESS').toArray(),
    reader.transactions.where('cardId').equals(VIRTUAL_CONSUMPTION_CARD_ID).toArray(),
    getBookkeepingStart(reader),
    reader.cards.toArray(),
  ]);
  const allowed = new Set(
    cards.filter((card) => card.type === 'SAVINGS' && card.isFundCash !== 1).map((card) => card.id),
  );
  const startMonth = hasConsumptionHistory(start) ? undefined : start?.startDate.slice(0, 7);
  const budgetByMonth = new Map<string, Cents>();
  for (const row of budgets) {
    if (allowed.has(row.savingsCardId) && annualMonth(start, row.month) && row.month <= upTo && (!startMonth || row.month >= startMonth)) {
      budgetByMonth.set(row.month, (budgetByMonth.get(row.month) ?? 0) + row.amount);
    }
  }
  const excessByMonth = new Map<string, Cents>();
  for (const row of excessRows) {
    if (allowed.has(row.cardId) && annualMonth(start, row.month) && row.month <= upTo && (!startMonth || row.month >= startMonth)) {
      excessByMonth.set(row.month, (excessByMonth.get(row.month) ?? 0) + row.amount);
    }
  }
  const spentByMonth = new Map<string, Cents>();
  for (const row of transactions) {
    if (row.type !== 'OUT' || !isActiveConsumption(row, start)) continue;
    const month = row.date.slice(0, 7);
    if (month <= upTo) {
      spentByMonth.set(month, (spentByMonth.get(month) ?? 0) + -row.amount);
    }
  }
  const months = [...new Set([
    ...budgetByMonth.keys(),
    ...excessByMonth.keys(),
    ...spentByMonth.keys(),
  ])].sort();
  return { months, budgetByMonth, excessByMonth, spentByMonth, start };
}

async function series(upTo: string, reader: LedgerReader = db) {
  const values = await monthlyTotals(upTo, reader);
  let prepaid = 0;
  let carryoverTotal = 0;
  let assetCarryoverTotal = 0;
  let totalBudget = 0;
  let totalSpent = 0;
  let overspendPos = 0;
  for (const month of values.months) {
    const totals = consumptionMonthTotals({
      budget: values.budgetByMonth.get(month) ?? 0,
      excess: values.excessByMonth.get(month) ?? 0,
      spent: values.spentByMonth.get(month) ?? 0,
      prepaidStart: prepaid,
    });
    carryoverTotal += totals.carry;
    // Keep the full history for actual prepaid allocation. At a manual asset
    // restart, however, all funding through the opening month is already in
    // the user's newly entered balances; only later carry affects asset flows.
    if (!hasConsumptionHistory(values.start) || month > values.start!.startDate.slice(0, 7)) {
      assetCarryoverTotal += totals.carry;
    }
    totalBudget += totals.budget;
    totalSpent += totals.spent;
    overspendPos += totals.overspend;
    prepaid = totals.prepaidEnd;
  }
  return { bufferEnd: prepaid, carryoverTotal, assetCarryoverTotal, totalBudget, totalSpent, overspendPos };
}

export interface ConsumptionFundingRow {
  savingsCardId: string;
  savingsCardName: string;
  amount: string;
  carry: string;
  newTransfer: string;
}

export interface ConsumptionFundingView {
  month: string;
  budget: string;
  prepaidStart: string;
  rows: ConsumptionFundingRow[];
}

export const consumptionBudgetService = {
  /** A savings card's exact-month contribution; missing values stay empty in the editor. */
  async contribution(savingsCardId: string, month: string, reader: LedgerReader = db): Promise<string> {
    const [start, card] = await Promise.all([getBookkeepingStart(reader), reader.cards.get(savingsCardId)]);
    if (card?.isFundCash === 1) return '';
    if (!annualMonth(start, month)) return '';
    if (start && !hasConsumptionHistory(start) && month < start.startDate.slice(0, 7)) return '';
    const row = await reader.consumptionBudgets
      .where('[savingsCardId+month]')
      .equals([savingsCardId, month])
      .first();
    return row ? fromCents(row.amount) : '';
  },

  /** Replace a savings card's exact-month contribution; zero removes it. */
  async setBudget(input: { savingsCardId: string; month: string; amount: string }): Promise<void> {
    await assertConsumptionMonth(input.month);
    const amount = toCents(input.amount || '0');
    const card = await db.cards.get(input.savingsCardId);
    if (!card || card.type !== 'SAVINGS') throw new Error('储蓄卡不存在');
    if (card.isFundCash === 1 && amount > 0) throw new Error('基金资金卡不参与消费预算');
    const existing = await db.consumptionBudgets
      .where('[savingsCardId+month]')
      .equals([input.savingsCardId, input.month])
      .first();
    if (amount <= 0) {
      if (existing) await db.consumptionBudgets.delete(existing.id);
      return;
    }
    if (existing) {
      await db.consumptionBudgets.update(existing.id, { amount, updatedAt: nowTs() });
      return;
    }
    const row: ConsumptionBudgetRow = {
      id: newId(),
      savingsCardId: input.savingsCardId,
      month: input.month,
      amount,
      updatedAt: nowTs(),
    };
    await db.consumptionBudgets.add(row);
  },

  /** Global monthly quota = sum of every savings card's contribution for this exact month. */
  async quotaFor(month: string, reader: LedgerReader = db): Promise<Cents> {
    const [start, cards] = await Promise.all([getBookkeepingStart(reader), reader.cards.toArray()]);
    if (!annualMonth(start, month) || (start && !hasConsumptionHistory(start) && month < start.startDate.slice(0, 7))) return 0;
    const allowed = new Set(
      cards.filter((card) => card.type === 'SAVINGS' && card.isFundCash !== 1).map((card) => card.id),
    );
    const rows = await reader.consumptionBudgets.where('month').equals(month).toArray();
    return rows.filter((row) => allowed.has(row.savingsCardId)).reduce((sum, row) => sum + row.amount, 0);
  },

  /** Global monthly excess recharge, without card weighting or cross-month fallback. */
  async excessFor(month: string, reader: LedgerReader = db): Promise<Cents> {
    const [start, cards] = await Promise.all([getBookkeepingStart(reader), reader.cards.toArray()]);
    if (!annualMonth(start, month) || (start && !hasConsumptionHistory(start) && month < start.startDate.slice(0, 7))) return 0;
    const allowed = new Set(
      cards.filter((card) => card.type === 'SAVINGS' && card.isFundCash !== 1).map((card) => card.id),
    );
    const rows = await reader.savingsEntries.where('kind').equals('EXCESS').toArray();
    return rows
      .filter((row) => allowed.has(row.cardId) && row.month === month)
      .reduce((sum, row) => sum + row.amount, 0);
  },

  /** Saved funding and the single globally allocated carry pool for a month. */
  async fundingForMonth(month: string, reader: LedgerReader = db): Promise<ConsumptionFundingView> {
    const [cards, budgets, prepaidText, start] = await Promise.all([
      reader.cards.toArray(),
      reader.consumptionBudgets.where('month').equals(month).toArray(),
      this.bufferBefore(month, reader),
      getBookkeepingStart(reader),
    ]);
    const savings = cards
      .filter((card) => card.type === 'SAVINGS' && card.isFundCash !== 1)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    const activeBudgets = !annualMonth(start, month) || (start && !hasConsumptionHistory(start) && month < start.startDate.slice(0, 7)) ? [] : budgets;
    const bySavings = new Map(activeBudgets.map((row) => [row.savingsCardId, row.amount]));
    const allocations = allocateCarry(
      savings.map((card) => ({ savingsCardId: card.id, budget: bySavings.get(card.id) ?? 0 })),
      toCents(prepaidText),
    );
    const allocationByCard = new Map(allocations.map((row) => [row.savingsCardId, row]));
    return {
      month,
      budget: fromCents(allocations.reduce((sum, row) => sum + row.budget, 0)),
      prepaidStart: prepaidText,
      rows: savings.map((card) => {
        const row = allocationByCard.get(card.id)!;
        return {
          savingsCardId: card.id,
          savingsCardName: card.name,
          amount: fromCents(row.budget),
          carry: fromCents(row.carry),
          newTransfer: fromCents(row.newTransfer),
        };
      }),
    };
  },

  async bufferBefore(month: string, reader: LedgerReader = db): Promise<string> {
    const values = await series(prevMonth(month), reader);
    return fromCents(Math.max(0, values.bufferEnd));
  },

  async reconcileTotals(refMonth: string, reader: LedgerReader = db): Promise<{
    totalBudget: Cents;
    totalSpent: Cents;
    carryover: Cents;
    overspendPos: Cents;
    buffer: Cents;
  }> {
    const values = await series(refMonth, reader);
    return {
      totalBudget: values.totalBudget,
      totalSpent: values.totalSpent,
      carryover: values.assetCarryoverTotal,
      overspendPos: values.overspendPos,
      buffer: values.bufferEnd,
    };
  },

  /** 完整消费口径的逐月超支；不受资产重新起账月份截断。 */
  async overspendByMonth(refMonth: string, reader: LedgerReader = db): Promise<{ month: string; overspend: Cents }[]> {
    const values = await monthlyTotals(refMonth, reader);
    if (!annualMonth(values.start, refMonth)) return [];
    const firstMonth = values.months[0];
    if (!firstMonth) return [];
    const rows: { month: string; overspend: Cents }[] = [];
    let prepaid = 0;
    for (let month = firstMonth; month <= refMonth; month = nextMonth(month)) {
      const totals = consumptionMonthTotals({
        budget: values.budgetByMonth.get(month) ?? 0,
        excess: values.excessByMonth.get(month) ?? 0,
        spent: values.spentByMonth.get(month) ?? 0,
        prepaidStart: prepaid,
      });
      rows.push({ month, overspend: totals.overspend });
      prepaid = totals.prepaidEnd;
    }
    return rows;
  },
};
