import {
  useMutation as useReactMutation, useQuery as useReactQuery, useQueryClient,
  type UseMutationOptions, type UseQueryOptions,
} from '@tanstack/react-query';
import { useLedgerView } from '../components/LedgerProvider';
import type { LedgerReader } from '../services/ledgerReader';
import { getBookkeepingStart, withLedgerWrite } from '../services/bookkeepingScope';
import { cardsService } from '../services/cards.service';
import type { CardType } from './types';
import { txService } from '../services/transactions.service';
import { comparisonService } from '../services/comparison.service';
import { summaryService } from '../services/summary.service';
import { cardViewService } from '../services/cardview.service';
import { budgetPlanService } from '../services/budgetPlan.service';
import { savingsActualService } from '../services/savingsActual.service';
import { savingsEntryService } from '../services/savingsEntry.service';
import { savingsLogService } from '../services/savingsLog.service';
import { consumptionBudgetService } from '../services/consumptionBudget.service';
import { savingsSummaryService } from '../services/savingsSummary.service';
import { spendService } from '../services/spend.service';
import { spendStatsService } from '../services/spendStats.service';
import { reconciliationService } from '../services/reconciliation.service';
import { incomeCompareService } from '../services/incomeCompare.service';
import { categoriesService } from '../services/categories';
import { initialBalanceLogService } from '../services/initialBalanceLog.service';
import { fundSavingsService } from '../services/fundSavings.service';
import { bookkeepingRestartService } from '../services/bookkeepingRestart.service';
import { consumptionHistoryRecoveryService } from '../services/consumptionHistoryRecovery.service';
import { fromCents } from '../domain/money';

function useQuery<T>(options: Omit<UseQueryOptions<T>, 'queryFn'> & { queryFn: (reader: LedgerReader) => Promise<T> }) {
  const ledger = useLedgerView();
  return useReactQuery({
    ...options,
    queryKey: ledger.cacheKey ? [ledger.cacheKey, ...options.queryKey] : options.queryKey,
    queryFn: () => options.queryFn(ledger.reader),
  });
}

function useMutation<T, V = void>(options: UseMutationOptions<T, Error, V>) {
  const ledger = useLedgerView();
  return useReactMutation({
    ...options,
    mutationFn: (variables, context) => withLedgerWrite(
      ledger.generation, ledger.archivedYear !== null,
      () => options.mutationFn!(variables, context),
      ledger.checkedYear,
    ),
  });
}

// ---- 当前账本起点与手工重新起账 ----
export function useBookkeepingStart() {
  return useQuery({ queryKey: ['bookkeepingStart'], queryFn: (reader) => getBookkeepingStart(reader) });
}
export function useRestartBookkeeping() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => bookkeepingRestartService.restart(),
    onSuccess: () => qc.invalidateQueries(),
  });
}
export function useRestoreConsumptionHistory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: unknown) => consumptionHistoryRecoveryService.restore(input),
    onSuccess: () => qc.invalidateQueries(),
  });
}
export function useConsumptionReconcileTotals(month: string) {
  return useQuery({
    queryKey: ['consumptionBudget', 'reconcileTotals', month],
    queryFn: async (reader) => {
      const [totals, excess] = await Promise.all([
        consumptionBudgetService.reconcileTotals(month, reader),
        savingsEntryService.cumExcessUpTo(month, reader),
      ]);
      return {
        budget: fromCents(totals.totalBudget),
        excess: fromCents(excess),
        spent: fromCents(totals.totalSpent),
        overspend: fromCents(totals.overspendPos),
      };
    },
  });
}

// ---- 失效所有受余额影响的视图 ----
function useInvalidateLedger() {
  const qc = useQueryClient();
  const { cacheKey } = useLedgerView();
  return () => {
    if (cacheKey) {
      void qc.invalidateQueries({ queryKey: [cacheKey] });
      return;
    }
    qc.invalidateQueries({ queryKey: ['cards'] });
    qc.invalidateQueries({ queryKey: ['transactions'] });
    qc.invalidateQueries({ queryKey: ['budgets'] });
    qc.invalidateQueries({ queryKey: ['comparison'] });
    qc.invalidateQueries({ queryKey: ['summary'] });
    qc.invalidateQueries({ queryKey: ['cardviews'] });
    qc.invalidateQueries({ queryKey: ['budgetPlan'] });
    qc.invalidateQueries({ queryKey: ['savings'] });
    qc.invalidateQueries({ queryKey: ['spend'] });
    qc.invalidateQueries({ queryKey: ['consumptionBudget'] });
    qc.invalidateQueries({ queryKey: ['reconciliation'] });
    qc.invalidateQueries({ queryKey: ['incomeCompare'] });
    qc.invalidateQueries({ queryKey: ['initialBalanceLogs'] });
    qc.invalidateQueries({ queryKey: ['fundSavings'] });
    qc.invalidateQueries({ queryKey: ['bookkeepingStart'] });
  };
}

// ---- Cards ----
export function useCards() {
  return useQuery({ queryKey: ['cards'], queryFn: (reader) => cardsService.list(reader) });
}
export function useCreateCard() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      name: string;
      type?: CardType;
      initialBalance?: string;
      isDefault?: boolean;
      isFundCash?: boolean;
    }) => cardsService.create(body),
    onSuccess: inv,
  });
}
export function useUpdateCard() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      name?: string;
      type?: CardType;
      initialBalance?: string;
      isFundCash?: boolean;
    }) => cardsService.update(id, body),
    onSuccess: inv,
  });
}
export function useDeleteCard() {
  const inv = useInvalidateLedger();
  return useMutation({ mutationFn: (id: string) => cardsService.remove(id), onSuccess: inv });
}
export function useSetDefaultCard() {
  const inv = useInvalidateLedger();
  return useMutation({ mutationFn: (id: string) => cardsService.setDefault(id), onSuccess: inv });
}
export function useReorderCards() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (orderedIds: string[]) => cardsService.reorder(orderedIds),
    onSuccess: inv,
  });
}

// ---- Categories ----
export function useCategories() {
  return useQuery({ queryKey: ['categories'], queryFn: (reader) => categoriesService.get(reader) });
}
export function useCategoryList() {
  return useQuery({ queryKey: ['categories', 'all'], queryFn: (reader) => categoriesService.listAll(reader) });
}
export function useAddCategory() {
  const invalidate = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: { kind: 'income' | 'expense'; name: string }) => categoriesService.add(body),
    onSuccess: invalidate,
  });
}
export function useRenameCategory() {
  const invalidate = useInvalidateLedger();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => categoriesService.rename(id, name),
    onSuccess: invalidate,
  });
}
export function useRemoveCategory() {
  const invalidate = useInvalidateLedger();
  return useMutation({
    mutationFn: (id: string) => categoriesService.remove(id),
    onSuccess: invalidate,
  });
}

// ---- Transactions ----
export function useTransactions(filter: { cardId?: string; from?: string; to?: string } = {}) {
  return useQuery({
    queryKey: ['transactions', filter],
    queryFn: (reader) => txService.list(filter, reader),
  });
}
export function useCreateEntry() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      cardId: string;
      type: 'IN' | 'OUT';
      amount: string;
      date?: string;
      category?: string;
      note?: string;
    }) => txService.createEntry(body),
    onSuccess: inv,
  });
}
export function useTransfer() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      cardId: string;
      direction: 'OUT' | 'IN';
      peerCardId: string;
      amount: string;
      date?: string;
      note?: string;
    }) => txService.transfer(body),
    onSuccess: inv,
  });
}
export function useSetBalance() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: { cardId: string; targetBalance: string; date?: string; note?: string }) =>
      txService.setActualBalance(body),
    onSuccess: inv,
  });
}
export function useDeleteTransaction() {
  const inv = useInvalidateLedger();
  return useMutation({ mutationFn: (id: string) => txService.remove(id), onSuccess: inv });
}
export function useUpdateTransaction() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      amount?: string;
      category?: string;
      note?: string;
      date?: string;
    }) => txService.update(id, body),
    onSuccess: inv,
  });
}

// ---- Card views (类型化摘要，随日期变化) ----
export function useCardViews(date?: string) {
  return useQuery({
    queryKey: ['cardviews', date ?? 'today'],
    queryFn: () => cardViewService.list(date),
  });
}

// ---- 储蓄卡预算细节（按月） ----
export function useBudgetMonths(cardId: string, extraMonths: string[] = []) {
  return useQuery({
    queryKey: ['budgetPlan', cardId, extraMonths],
    queryFn: (reader) => budgetPlanService.months(cardId, extraMonths, reader),
    enabled: !!cardId,
  });
}
export function useAddBudgetDetail() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      cardId: string;
      month: string;
      label: string;
      category?: string;
      kind: 'IN' | 'OUT' | 'EXPENSE' | 'TRANSFER_IN';
      amount: string;
    }) => budgetPlanService.addDetail(body),
    onSuccess: inv,
  });
}
export function useBudgetTransfer() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      cardId: string;
      peerCardId: string;
      month: string;
      amount: string;
      note?: string;
    }) => budgetPlanService.transfer(body),
    onSuccess: inv,
  });
}
export function useDeleteBudgetDetail() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (id: string) => budgetPlanService.deleteDetail(id),
    onSuccess: inv,
  });
}
export function useBudgetCurrentMonth(cardId: string, month: string) {
  return useQuery({
    queryKey: ['budgetPlan', 'current', cardId, month],
    queryFn: (reader) => budgetPlanService.currentMonthView(cardId, month, reader),
    enabled: !!cardId,
  });
}

export function useInitialBalanceLogs(cardId: string) {
  return useQuery({
    queryKey: ['initialBalanceLogs', cardId],
    queryFn: (reader) => initialBalanceLogService.list(cardId, reader),
    enabled: !!cardId,
  });
}

// ---- 每月真实储蓄额 ----
export function useSavingsList(cardId: string) {
  return useQuery({
    queryKey: ['savings', cardId],
    queryFn: (reader) => savingsActualService.list(cardId, reader),
    enabled: !!cardId,
  });
}
export function useSetSavingsAmount() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: { cardId: string; month: string; amount: string }) =>
      savingsActualService.setAmount(body),
    onSuccess: inv,
  });
}

// ---- 储蓄卡多笔条目（收入 / 超额支出） ----
export function useSavingsEntries(cardId: string, month: string) {
  return useQuery({
    queryKey: ['savings', 'entries', cardId, month],
    queryFn: (reader) => savingsEntryService.list(cardId, month, reader),
    enabled: !!cardId,
  });
}
export function useAddSavingsEntry() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      cardId: string;
      month: string;
      kind: 'INCOME' | 'EXCESS';
      amount: string;
      note?: string;
    }) => savingsEntryService.add(body),
    onSuccess: inv,
  });
}
export function useRemoveSavingsEntry() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (id: string) => savingsEntryService.remove(id),
    onSuccess: inv,
  });
}
export function useSetSavingsEntry() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      cardId: string;
      month: string;
      kind: 'INCOME' | 'EXCESS';
      amount: string;
    }) => savingsEntryService.setEntry(body),
    onSuccess: inv,
  });
}
// ---- 本月消费预算（储蓄卡→全局虚拟消费账户） ----
export function useConsumptionBudget(savingsCardId: string, month: string) {
  return useQuery({
    queryKey: ['consumptionBudget', savingsCardId, month],
    queryFn: (reader) => consumptionBudgetService.contribution(savingsCardId, month, reader),
    enabled: !!savingsCardId,
  });
}
export function useConsumptionFunding(month: string) {
  return useQuery({
    queryKey: ['consumptionBudget', 'funding', month],
    queryFn: (reader) => consumptionBudgetService.fundingForMonth(month, reader),
  });
}
export function useSetConsumptionBudget() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: { savingsCardId: string; month: string; amount: string }) =>
      consumptionBudgetService.setBudget(body),
    onSuccess: inv,
  });
}

export function useSavingsLogs(cardId: string, month: string) {
  return useQuery({
    queryKey: ['savings', 'logs', cardId, month],
    queryFn: (reader) => savingsLogService.list(cardId, month, reader),
    enabled: !!cardId,
  });
}
export function useAddSavingsLog() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      cardId: string;
      month: string;
      field: 'AMOUNT' | 'INCOME' | 'EXCESS';
      amount: string;
    }) => savingsLogService.add(body),
    onSuccess: inv,
  });
}
export function useRemoveSavings() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (id: string) => savingsActualService.remove(id),
    onSuccess: inv,
  });
}
export function useClearSavingsMonth() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: { cardId: string; month: string }) =>
      savingsActualService.clearMonth(body.cardId, body.month),
    onSuccess: inv,
  });
}
export function useSavingsSummary() {
  return useQuery({
    queryKey: ['savings', 'summary'],
    queryFn: (reader) => savingsSummaryService.list(reader),
  });
}
export function useSavingsSummaryAsOf(refMonth: string) {
  return useQuery({
    queryKey: ['savings', 'summary', refMonth],
    queryFn: (reader) => savingsSummaryService.listAsOf(refMonth, reader),
  });
}

// ---- 全局消费账户的按月/期间视图 ----
export function useSpendMonth(month: string) {
  return useQuery({
    queryKey: ['spend', 'month', month],
    queryFn: (reader) => spendService.monthView(month, reader),
  });
}
export function useSpendPeriod(prefix: string) {
  return useQuery({
    queryKey: ['spend', 'period', prefix],
    queryFn: (reader) => spendService.periodView(prefix, reader),
  });
}
// ---- 基金：仅保存月度当前市值 ----
export function useSetFundSavings() {
  const inv = useInvalidateLedger();
  return useMutation({
    mutationFn: (body: {
      month?: string;
      marketValue: string;
    }) => fundSavingsService.set(body),
    onSuccess: inv,
  });
}

export function useFundSavings(refMonth: string) {
  return useQuery({
    queryKey: ['fundSavings', refMonth],
    queryFn: (reader) => fundSavingsService.get(refMonth, reader),
    enabled: !!refMonth,
  });
}

export function useFundSavingsHistory() {
  return useQuery({
    queryKey: ['fundSavings', 'history'],
    queryFn: (reader) => fundSavingsService.list(reader),
  });
}

// ---- 消费分类统计 ----
export function useSpendStats(prefix: string) {
  return useQuery({
    queryKey: ['spend', 'stats', prefix],
    queryFn: (reader) => spendStatsService.byCategory(prefix, reader),
  });
}

// ---- 收入对比 ----
export function useIncomeCompare(prefix: string) {
  return useQuery({
    queryKey: ['incomeCompare', prefix],
    queryFn: (reader) => incomeCompareService.compute(prefix, reader),
  });
}

// ---- 对账 ----
export function useReconciliation(refMonth: string) {
  return useQuery({
    queryKey: ['reconciliation', refMonth],
    queryFn: (reader) => reconciliationService.compute(refMonth, reader),
  });
}
export function useReconciliationBreakdown(refMonth: string) {
  return useQuery({
    queryKey: ['reconciliation', 'breakdown', refMonth],
    queryFn: (reader) => reconciliationService.breakdown(refMonth, reader),
  });
}

// ---- Comparison / Summary ----
export function useComparison(date?: string) {
  return useQuery({
    queryKey: ['comparison', date ?? 'today'],
    queryFn: () => comparisonService.compare(date),
  });
}
export function useSummary(month?: string) {
  return useQuery({
    queryKey: ['summary', month ?? 'current'],
    queryFn: () => summaryService.monthly(month),
  });
}
