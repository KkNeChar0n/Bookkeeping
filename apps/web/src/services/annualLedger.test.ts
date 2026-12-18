import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { db } from '../db/db';
import { VIRTUAL_CONSUMPTION_CARD_ID } from '../domain/consumption';
import { annualLedgerService } from './annualLedger.service';
import { backupService } from './backup.service';
import { bookkeepingRestartService } from './bookkeepingRestart.service';
import { ledgerGeneration, withLedgerWrite } from './bookkeepingScope';
import { cardsService } from './cards.service';
import { consumptionBudgetService } from './consumptionBudget.service';
import { fundSavingsService } from './fundSavings.service';
import { archivedLedgerReader } from './ledgerReader';
import { parseAnnualSnapshot } from './ledgerSnapshot';
import { reconciliationService } from './reconciliation.service';
import { savingsActualService } from './savingsActual.service';
import { txService } from './transactions.service';

const turn = '2027-01-05';
const bank = 'bank';
const cash = 'cash';

beforeEach(async () => {
  await db.open();
  await db.cards.bulkAdd([
    { id: bank, name: '邮政银行', type: 'SAVINGS', initialBalance: 13_000_000, createdAt: 1, sortOrder: 1, isDefault: 1 },
    { id: cash, name: '基金资金卡', type: 'SAVINGS', initialBalance: 0, createdAt: 1, sortOrder: 2, isDefault: 0, isFundCash: 1 },
  ]);
  await db.bookkeepingStart.put({
    id: 'active', startDate: '2026-10-01', createdAt: 30,
    manualOpening: true, consumptionHistory: true, openingSavings: [],
  });
  await savingsActualService.setAmount({ cardId: bank, month: '2026-12', amount: '100000' });
  await savingsActualService.setAmount({ cardId: cash, month: '2026-12', amount: '2000' });
  await fundSavingsService.set({ month: '2026-12', marketValue: '30000' });
  await db.consumptionBudgets.add({ id: 'december', savingsCardId: bank, month: '2026-12', amount: 10_000, updatedAt: 2 });
  await db.savingsEntries.add({ id: 'recharge', cardId: bank, month: '2026-12', amount: 15_000, kind: 'EXCESS', createdAt: 2 });
  await txService.createEntry({ cardId: VIRTUAL_CONSUMPTION_CARD_ID, type: 'OUT', date: '2026-12-07', amount: '120' });
});

afterEach(async () => { db.close(); await db.delete(); });


test('December stays unchanged and January opens automatically with zero budget and no inherited assets', async () => {
  const old = await backupService.exportAll();
  assert.equal(await annualLedgerService.ensureCurrentYear('2026-12-31'), false);
  const unchanged = await backupService.exportAll();
  assert.deepEqual({ ...unchanged, exportedAt: '' }, { ...old, exportedAt: '' });

  const december = await reconciliationService.compute('2026-12');
  assert.equal(await annualLedgerService.ensureCurrentYear('2027-01-01'), true);
  const start = await db.bookkeepingStart.get('active');
  assert.equal(start?.startDate, '2027-01-01');
  assert.deepEqual(start?.annualOpening, { automatic: true });
  assert.deepEqual(start?.openingSavings, []);
  assert.equal((await db.cards.get(bank))?.initialBalance, 0);
  assert.equal(await db.savingsActuals.count(), 0);
  assert.equal(await db.fundSavingsSnapshots.count(), 0);

  const jan = await reconciliationService.compute('2027-01');
  assert.deepEqual([jan.budgetTotal, jan.actualTotal, jan.diff, jan.overspend, jan.prepaid],
    ['0.00', '0.00', '0.00', '0.00', '0.00']);
  assert.equal(jan.savingsFilled, false);
  assert.equal(jan.fundMarketValueFilled, false);
  assert.equal(jan.openingDifference, undefined);
  assert.equal(await consumptionBudgetService.bufferBefore('2027-01'), '0.00');
  assert.equal((await reconciliationService.compute('2026-12')).reconciliationAvailable, false);
  const archived = archivedLedgerReader(parseAnnualSnapshot((await annualLedgerService.archive(2026))!));
  assert.deepEqual(await reconciliationService.compute('2026-12', archived), december);
});

test('the original pages can fill January from zero and consumption can carry to February', async () => {
  await annualLedgerService.ensureCurrentYear(turn);
  await cardsService.update(bank, { initialBalance: '132000' });
  await savingsActualService.setAmount({ cardId: bank, month: '2027-01', amount: '100000' });
  await savingsActualService.setAmount({ cardId: cash, month: '2027-01', amount: '2000' });
  await fundSavingsService.set({ month: '2027-01', marketValue: '30000' });
  const jan = await reconciliationService.compute('2027-01');
  assert.deepEqual([jan.budgetTotal, jan.actualTotal, jan.diff, jan.interest, jan.savingsFilled, jan.fundMarketValueFilled],
    ['132000.00', '132000.00', '0.00', '0.00', true, true]);
  assert.equal(jan.openingDifference, undefined);
  assert.equal((await savingsActualService.balanceAsOf(bank, '2027-01'))?.fromOpening, undefined);
  await consumptionBudgetService.setBudget({ savingsCardId: bank, month: '2027-01', amount: '100' });
  await consumptionBudgetService.setBudget({ savingsCardId: bank, month: '2027-02', amount: '40' });
  await txService.createEntry({ cardId: VIRTUAL_CONSUMPTION_CARD_ID, type: 'OUT', date: '2027-01-10', amount: '75' });
  assert.equal((await consumptionBudgetService.fundingForMonth('2027-02')).rows[0].carry, '25.00');
});

test('opening the app late retains records by their January dates and archived reports stay stable', async () => {
  const january = await txService.createEntry({ cardId: VIRTUAL_CONSUMPTION_CARD_ID, type: 'OUT', date: '2027-01-03', amount: '23' });
  await savingsActualService.setAmount({ cardId: bank, month: '2027-01', amount: '100100' });
  await fundSavingsService.set({ month: '2027-01', marketValue: '30500' });
  await db.budgetDetails.add({ id: 'january-income', cardId: bank, month: '2027-01', amount: 10_000, label: '收入', kind: 'IN', createdAt: 10 });
  await db.budgetSnapshots.bulkAdd([
    { id: 'old-plan', date: '2026-12-01', note: null, createdAt: 1 },
    { id: 'new-plan', date: '2027-01-01', note: null, createdAt: 1 },
  ]);
  await db.budgetLines.bulkAdd([
    { id: 'old-line', snapshotId: 'old-plan', cardId: bank, inAmount: 5, outAmount: 0 },
    { id: 'new-line', snapshotId: 'new-plan', cardId: bank, inAmount: 6, outAmount: 0 },
  ]);
  const december = await reconciliationService.compute('2026-12');
  const decemberBreakdown = await reconciliationService.breakdown('2026-12');
  await annualLedgerService.ensureCurrentYear(turn);
  const archive = parseAnnualSnapshot((await annualLedgerService.archive(2026))!);
  const reader = archivedLedgerReader(archive);
  assert.deepEqual(await reconciliationService.compute('2026-12', reader), december);
  assert.deepEqual(await reconciliationService.breakdown('2026-12', reader), decemberBreakdown);
  assert.deepEqual(archive.budgetLines.map((line) => line.id), ['old-line']);
  assert.deepEqual((await db.budgetLines.toArray()).map((line) => line.id), ['new-line']);
  assert.equal(archive.transactions.some((row) => row.id === january.id), false);
  assert.equal(await db.transactions.count(), 1);
  assert.equal((await savingsActualService.balanceAsOf(bank, '2027-01'))?.amount, 10_010_000);
  assert.equal((await fundSavingsService.get('2027-01')).marketValue, '30500.00');
  assert.ok(await db.budgetDetails.get('january-income'));
  await cardsService.update(bank, { name: '新卡名' });
  assert.equal((await cardsService.list(reader))[0].name, '邮政银行');
});

test('automatic years round-trip in backups and existing manual opening amounts remain compatible', async () => {
  await annualLedgerService.ensureCurrentYear(turn);
  const automatic = await backupService.exportAll();
  assert.equal(automatic.version, 16);
  assert.equal(automatic.annualArchives.length, 1);
  await backupService.importAll(automatic);
  assert.deepEqual((await db.bookkeepingStart.get('active'))?.annualOpening, { automatic: true });
  await assert.rejects(backupService.importAll({
    ...automatic, annualArchives: [...automatic.annualArchives, ...automatic.annualArchives],
  }), /年份重复/);

  const start = automatic.bookkeepingStart!;
  const previousManualBackup = {
    ...automatic,
    cards: automatic.cards.map((card) => card.id === bank ? { ...card, initialBalance: 13_190_000 } : card),
    bookkeepingStart: {
      ...start,
      openingSavings: [{ cardId: bank, amount: 10_000_000 }, { cardId: cash, amount: 200_000 }],
      annualOpening: { fundMarketValue: 3_000_000 },
    },
  };
  await backupService.importAll(previousManualBackup);
  assert.equal(await annualLedgerService.ensureCurrentYear(turn), false);
  const jan = await reconciliationService.compute('2027-01');
  assert.equal(jan.diff, '100.00');
  assert.equal(jan.openingDifference, '100.00');
  assert.equal(jan.interest, '0.00');
  await bookkeepingRestartService.restart();
  assert.deepEqual((await backupService.exportAll()).annualArchives, automatic.annualArchives);
});

test('concurrent checks archive once, do not run backwards, and stale or historical writes are rejected', async () => {
  const staleGeneration = ledgerGeneration(await db.bookkeepingStart.get('active'));
  const results = await Promise.all([annualLedgerService.ensureCurrentYear(turn), annualLedgerService.ensureCurrentYear(turn)]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(await annualLedgerService.ensureCurrentYear('2026-12-31'), false);
  assert.equal(await db.annualArchives.count(), 1);
  const write = () => cardsService.update(bank, { name: '不应写入' });
  await assert.rejects(withLedgerWrite(staleGeneration, false, write), /已切换/);
  await assert.rejects(withLedgerWrite(undefined, true, write), /只能查看/);
  const currentGeneration = ledgerGeneration(await db.bookkeepingStart.get('active'));
  await assert.rejects(withLedgerWrite(currentGeneration, false, write, new Date().getFullYear() - 1), /切换到新年度/);
  await assert.rejects(txService.createEntry({ cardId: VIRTUAL_CONSUMPTION_CARD_ID, type: 'OUT', date: '2026-12-31', amount: '1' }), /已归档/);
  assert.equal((await db.cards.get(bank))?.name, '邮政银行');
});

test('a late storage failure rolls back the archive, dates, and account openings together', async () => {
  const fail = () => { throw new Error('cannot save new opening'); };
  db.bookkeepingStart.hook('updating', fail);
  const before = await backupService.exportAll();
  try {
    await assert.rejects(annualLedgerService.ensureCurrentYear(turn), /cannot save new opening/);
  } finally {
    db.bookkeepingStart.hook('updating').unsubscribe(fail);
  }
  const after = await backupService.exportAll();
  assert.deepEqual({ ...after, exportedAt: '' }, { ...before, exportedAt: '' });
});

test('coming back after multiple years keeps each archived year and only starts the current year once', async () => {
  await annualLedgerService.ensureCurrentYear(turn);
  await cardsService.update(bank, { initialBalance: '500' });
  await savingsActualService.setAmount({ cardId: bank, month: '2027-12', amount: '490' });
  const report2027 = await reconciliationService.compute('2027-12');
  const archive2026 = await db.annualArchives.get(2026);
  await annualLedgerService.ensureCurrentYear('2029-02-15');
  assert.deepEqual(await db.annualArchives.get(2026), archive2026);
  assert.deepEqual(await annualLedgerService.list('2029-02-15'), { activeYear: 2029, archives: [2028, 2027, 2026] });
  const old = archivedLedgerReader(parseAnnualSnapshot((await annualLedgerService.archive(2027))!));
  assert.deepEqual(await reconciliationService.compute('2027-12', old), report2027);
  assert.equal((await db.bookkeepingStart.get('active'))?.startDate, '2029-01-01');
  assert.equal((await db.cards.get(bank))?.initialBalance, 0);
  const backup = await backupService.exportAll();
  await backupService.importAll(backup);
  assert.deepEqual((await backupService.exportAll()).annualArchives, backup.annualArchives);
});
