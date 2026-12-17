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
const balances = [{ id: bank, actual: '100000', budget: '132000' }, { id: cash, actual: '2000' }];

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

async function confirmedInput() {
  const preview = await annualLedgerService.preview(2026, turn);
  return { year: 2026, version: preview.version, cards: balances, fund: '30000' };
}

test('preview is read-only, distinguishes missing values, and opening cannot be confirmed in December', async () => {
  const preview = await annualLedgerService.preview(2026, '2026-12-31');
  assert.equal(preview.canConfirm, false);
  assert.equal(preview.fundReference?.amount, '30000.00');
  assert.deepEqual(preview.cards[0].reference, { amount: '100000.00', period: '2026-12' });
  const input = await confirmedInput();
  await assert.rejects(annualLedgerService.close(input, '2026-12-31'), /1 月 1 日/);
  await assert.rejects(annualLedgerService.close({ ...input, fund: '' }, turn), /基金期初/);
  await assert.rejects(annualLedgerService.close({ ...input, cards: [{ id: bank, actual: '0', budget: '0' }] }, turn), /核对所有储蓄卡/);
  assert.equal(await db.annualArchives.count(), 0);
  assert.equal((await db.bookkeepingStart.get('active'))?.startDate, '2026-10-01');
});

test('Jan 1 uses the manually entered actual total exactly once and resets old carry and overspend', async () => {
  await annualLedgerService.close(await confirmedInput(), turn);
  const jan = await reconciliationService.compute('2027-01');
  assert.deepEqual([jan.budgetTotal, jan.actualTotal, jan.diff, jan.openingDifference, jan.overspend, jan.prepaid, jan.interest],
    ['132000.00', '132000.00', '0.00', '0.00', '0.00', '0.00', '0.00']);
  assert.equal((await fundSavingsService.get('2027-01')).fromOpening, true);
  assert.equal((await savingsActualService.balanceAsOf(bank, '2027-01'))?.fromOpening, true);
  assert.equal(await db.savingsActuals.count(), 0);
  assert.equal(await db.fundSavingsSnapshots.count(), 0);
  assert.equal(await consumptionBudgetService.bufferBefore('2027-01'), '0.00');
  assert.equal((await reconciliationService.compute('2026-12')).reconciliationAvailable, false);
  await consumptionBudgetService.setBudget({ savingsCardId: bank, month: '2027-01', amount: '100' });
  await consumptionBudgetService.setBudget({ savingsCardId: bank, month: '2027-02', amount: '40' });
  await txService.createEntry({ cardId: VIRTUAL_CONSUMPTION_CARD_ID, type: 'OUT', date: '2027-01-10', amount: '75' });
  assert.equal((await consumptionBudgetService.fundingForMonth('2027-02')).rows[0].carry, '25.00');
});

test('late closing retains January entries and preserves December reports in the read-only data source', async () => {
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
  await annualLedgerService.close(await confirmedInput(), turn);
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

test('nonzero opening difference is separate from January asset changes, and archived years round-trip in backups', async () => {
  const input = await confirmedInput();
  await annualLedgerService.close({ ...input, cards: [{ ...balances[0], budget: '131900' }, balances[1]] }, turn);
  const jan = await reconciliationService.compute('2027-01');
  assert.equal(jan.diff, '100.00');
  assert.equal(jan.openingDifference, '100.00');
  assert.equal(jan.interest, '0.00');
  const exported = await backupService.exportAll();
  assert.equal(exported.version, 16);
  assert.equal(exported.annualArchives.length, 1);
  await assert.rejects(backupService.importAll({ ...exported, annualArchives: [...exported.annualArchives, ...exported.annualArchives] }), /年份重复/);
  await backupService.importAll(exported);
  assert.deepEqual(await reconciliationService.compute('2027-01'), jan);
  assert.deepEqual((await backupService.exportAll()).annualArchives, exported.annualArchives);
  await bookkeepingRestartService.restart();
  assert.equal(await db.annualArchives.count(), 1);
  assert.deepEqual((await backupService.exportAll()).annualArchives, exported.annualArchives);
});

test('changed previews, archived writes, and a second confirmation cannot change the new ledger', async () => {
  const staleGeneration = ledgerGeneration(await db.bookkeepingStart.get('active'));
  const outdated = await confirmedInput();
  await cardsService.update(bank, { name: '邮政储蓄银行' });
  await assert.rejects(annualLedgerService.close(outdated, turn), /已有变动/);
  const fresh = await confirmedInput();
  const results = await Promise.allSettled([annualLedgerService.close(fresh, turn), annualLedgerService.close(fresh, turn)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(await db.annualArchives.count(), 1);
  const write = () => cardsService.update(bank, { name: '不应写入' });
  await assert.rejects(withLedgerWrite(staleGeneration, false, write), /已切换/);
  await assert.rejects(withLedgerWrite(undefined, true, write), /只能查看/);
  await assert.rejects(txService.createEntry({ cardId: VIRTUAL_CONSUMPTION_CARD_ID, type: 'OUT', date: '2026-12-31', amount: '1' }), /已归档/);
  assert.equal((await db.cards.get(bank))?.name, '邮政储蓄银行');
});

test('a late storage failure rolls back the archive, dates, and account openings together', async () => {
  const fail = () => { throw new Error('cannot save new opening'); };
  db.bookkeepingStart.hook('updating', fail);
  const before = await backupService.exportAll();
  try {
    await assert.rejects(annualLedgerService.close(await confirmedInput(), turn), /cannot save new opening/);
  } finally {
    db.bookkeepingStart.hook('updating').unsubscribe(fail);
  }
  const after = await backupService.exportAll();
  assert.deepEqual({ ...after, exportedAt: '' }, { ...before, exportedAt: '' });
});

test('a second yearly close keeps both reports, and the opening correction stays in its own year', async () => {
  await annualLedgerService.close(await confirmedInput(), turn);
  await cardsService.update(bank, { initialBalance: '131900' });
  const corrected = await reconciliationService.compute('2027-01');
  assert.equal(corrected.openingDifference, '100.00');
  assert.equal(corrected.interest, '0.00');
  const before = await db.annualArchives.get(2026);
  const report2027 = await reconciliationService.compute('2027-12');
  const next = await annualLedgerService.preview(2027, '2028-01-01');
  await annualLedgerService.close({ year: 2027, version: next.version, cards: balances, fund: '30000' }, '2028-01-01');
  assert.deepEqual(await db.annualArchives.get(2026), before);
  assert.deepEqual((await annualLedgerService.list('2028-01-01')).archives, [2027, 2026]);
  const old = archivedLedgerReader(parseAnnualSnapshot((await annualLedgerService.archive(2027))!));
  assert.deepEqual(await reconciliationService.compute('2027-12', old), report2027);
  assert.equal((await reconciliationService.compute('2028-01')).diff, '0.00');
  const backup = await backupService.exportAll();
  await backupService.importAll(backup);
  assert.deepEqual((await backupService.exportAll()).annualArchives, backup.annualArchives);
});
