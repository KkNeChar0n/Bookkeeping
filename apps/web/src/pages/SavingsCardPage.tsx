import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  useAddSavingsLog,
  useBookkeepingStart,
  useCards,
  useClearSavingsMonth,
  useConsumptionBudget,
  useConsumptionFunding,
  useSavingsEntries,
  useSavingsList,
  useSavingsLogs,
  useSetConsumptionBudget,
  useSetSavingsAmount,
  useSetSavingsEntry,
} from '../api/hooks';
import { CardManageBar } from '../components/CardManageBar';
import { fmtDateTime, fmtMoney } from '../lib/format';
import { fromCents } from '../domain/money';
import { BookkeepingScopeNotice } from '../components/BookkeepingScopeNotice';
import { limitPeriod, useLedgerDates, useLedgerView } from '../components/LedgerProvider';

const FIELD_LABEL = { AMOUNT: '真实储蓄金额', INCOME: '本月收入', EXCESS: '超额支出' } as const;

export function SavingsCardPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const cards = useCards();
  const list = useSavingsList(id);
  const setAmt = useSetSavingsAmount();
  const setEntry = useSetSavingsEntry();
  const addLog = useAddSavingsLog();
  const setCBudget = useSetConsumptionBudget();
  const clearMonth = useClearSavingsMonth();

  const card = cards.data?.find((item) => item.id === id);
  const isFundCash = card?.isFundCash === true;
  const { month: initialMonth, minMonth, maxMonth } = useLedgerDates();
  const readOnly = useLedgerView().archivedYear !== null;
  const [month, setMonth] = useState(initialMonth);
  const start = useBookkeepingStart().data;
  const startDate = start?.startDate;
  const historical = !!startDate && month < startDate.slice(0, 7);
  const canEditFunding = !isFundCash && (
    !historical || (start?.manualOpening === true && start.consumptionHistory === true)
  );
  const rows = list.data ?? [];
  const existing = rows.find((row) => row.month === month);
  const opening = start?.annualOpening && start.openingSavings.find((row) => row.cardId === id);
  const entries = useSavingsEntries(id, month);
  const logs = useSavingsLogs(id, month);
  const budget = useConsumptionBudget(id, month);
  const funding = useConsumptionFunding(month);
  const incomeTotal = (entries.data ?? [])
    .filter((entry) => entry.kind === 'INCOME')
    .reduce((sum, entry) => sum + Number(entry.amount), 0);
  const excessTotal = (entries.data ?? [])
    .filter((entry) => entry.kind === 'EXCESS')
    .reduce((sum, entry) => sum + Number(entry.amount), 0);

  const [amount, setAmount] = useState('');
  const [income, setIncome] = useState('');
  const [excess, setExcess] = useState('');
  const [budgetInput, setBudgetInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAmount(existing ? existing.amount : '');
    setIncome(incomeTotal > 0 ? String(incomeTotal) : '');
    setExcess(excessTotal > 0 ? String(excessTotal) : '');
  }, [month, existing?.amount, incomeTotal, excessTotal]);

  useEffect(() => {
    setBudgetInput(budget.data ?? '');
  }, [month, budget.data]);

  const savedContribution = Number(budget.data || 0);
  const savedGlobalBudget = Number(funding.data?.budget ?? 0);
  const prospectiveGlobalBudget = savedGlobalBudget - savedContribution + Number(budgetInput || 0);
  const fundingRow = funding.data?.rows.find((row) => row.savingsCardId === id);

  const saveAll = async () => {
    if (historical && !canEditFunding) return;
    setSaving(true);
    try {
      const nextAmount = amount === '' ? null : Number(amount);
      const oldAmount = existing ? Number(existing.amount) : null;
      if (!historical && nextAmount !== null && nextAmount !== oldAmount) {
        await addLog.mutateAsync({ cardId: id, month, field: 'AMOUNT', amount });
        await setAmt.mutateAsync({ cardId: id, month, amount });
      }
      if (!isFundCash && !historical && Number(income || 0) !== incomeTotal) {
        await addLog.mutateAsync({ cardId: id, month, field: 'INCOME', amount: income || '0' });
        await setEntry.mutateAsync({ cardId: id, month, kind: 'INCOME', amount: income || '0' });
      }
      if (!isFundCash && Number(excess || 0) !== excessTotal) {
        await addLog.mutateAsync({ cardId: id, month, field: 'EXCESS', amount: excess || '0' });
        await setEntry.mutateAsync({ cardId: id, month, kind: 'EXCESS', amount: excess || '0' });
      }
      if (!isFundCash && Number(budgetInput || 0) !== savedContribution) {
        await setCBudget.mutateAsync({ savingsCardId: id, month, amount: budgetInput || '0' });
      }
      navigate('/savings');
    } catch (error) {
      window.alert(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const logRows = (logs.data ?? []).filter((log) => !historical || log.field === 'EXCESS');
  return (
    <div>
      <div className="detail-header">
        <button className="ghost" onClick={() => navigate('/savings')}>
          ‹ 储蓄
        </button>
        <div className="detail-title">
          <strong>{card?.name ?? '储蓄卡'}</strong>
          <span className="type-tag">{isFundCash ? '基金资金卡' : '储蓄'}</span>
        </div>
        <span style={{ width: 40 }} />
      </div>

      <div className="card">
        <div className="field">
          <label>月份</label>
          <input type="month" min={minMonth} max={maxMonth} value={month}
            onChange={(event) => event.target.value && setMonth(limitPeriod(event.target.value, minMonth, maxMonth))} />
        </div>
        {!isFundCash && <BookkeepingScopeNotice month={month} />}
        {!readOnly && historical && canEditFunding && <div className="muted mt" style={{ fontSize: 12 }}>此处仅核对或修正历史消费定额与超额充值，参与完整消费累计；不会填写旧银行余额、收入，或改动当前真实资产。若累计金额有变，请同步核对新账预算期初及累计定额支出。</div>}
        {!historical && <>
        <div className="field">
          <label>真实储蓄金额</label>
          <input
            type="number"
            step="0.01"
            placeholder="填写真实储蓄金额"
            readOnly={readOnly}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
          {!existing && opening && <small className="muted">年度期初余额 {fmtMoney(fromCents(opening.amount))}</small>}
        </div>
        {!isFundCash && <div className="field">
          <label>本月收入</label>
          <input
            type="number"
            step="0.01"
            placeholder="0（可留空）"
            readOnly={readOnly}
            value={income}
            onChange={(event) => setIncome(event.target.value)}
          />
        </div>}
        </>}
        {canEditFunding && <>
        <div className="field">
          <label>超额充值 · 额外充给全局消费账户的钱</label>
          <input
            type="number"
            step="0.01"
            placeholder="0（可留空）"
            readOnly={readOnly}
            value={excess}
            onChange={(event) => setExcess(event.target.value)}
          />
        </div>
        <div className="divider" />
        <div className="field" style={{ margin: 0 }}>
          <label>本卡对 {month} 全局消费预算的贡献</label>
          <input
            type="number"
            step="0.01"
            placeholder="0"
            readOnly={readOnly}
            value={budgetInput}
            onChange={(event) => setBudgetInput(event.target.value)}
          />
          <div className="muted mt" style={{ fontSize: 12 }}>
            {readOnly ? '全局消费额度' : '保存后全局消费额度'} {fmtMoney(prospectiveGlobalBudget)}（所有储蓄卡当月贡献之和）
          </div>
          {fundingRow && Number(fundingRow.amount) > 0 && (
            <div className="muted" style={{ fontSize: 12 }}>
              当前已保存贡献 {fmtMoney(fundingRow.amount)} ＝ 分配结转 {fmtMoney(fundingRow.carry)}{' '}
              ＋ 本卡新转账 {fmtMoney(fundingRow.newTransfer)}；全局期初预充{' '}
              {fmtMoney(funding.data?.prepaidStart ?? '0')}
            </div>
          )}
        </div>
        </>}
        {!readOnly && (!historical || canEditFunding) && <button className="primary" onClick={saveAll} disabled={saving}>
          保存并返回
        </button>}
        {!readOnly && !historical && <button
          className="danger"
          style={{ width: '100%', marginTop: 8 }}
          onClick={async () => {
            if (
              !window.confirm(
                isFundCash
                  ? `清除 ${month} 的真实金额和修改流水？`
                  : `清除 ${month} 的全部数据（真实金额、收入、超额支出、消费预算、修改流水），恢复到初始状态？`,
              )
            )
              return;
            try {
              await clearMonth.mutateAsync({ cardId: id, month });
            } catch (error) {
              window.alert(error instanceof Error ? error.message : '清除失败');
            }
          }}
          disabled={clearMonth.isPending}
        >
          清除本月数据
        </button>}
      </div>

      {(canEditFunding || (readOnly && !historical)) && <>
      <div className="section-title">{month} · 修改流水</div>
      <div className="card">
        {logRows.length ? (
          logRows.map((log) => {
            const cleared = Number(log.amount) === 0 && log.field !== 'AMOUNT';
            const cls = log.field === 'INCOME' ? 'in' : log.field === 'EXCESS' ? 'out' : 'neutral';
            const sign = cleared
              ? ''
              : log.field === 'INCOME'
                ? '+'
                : log.field === 'EXCESS'
                  ? '−'
                  : '';
            return (
              <div className="tx" key={log.id}>
                <div>
                  <div>{FIELD_LABEL[log.field]}</div>
                  <div className="meta">{fmtDateTime(log.createdAt)}</div>
                </div>
                <span className={`amt ${cls}`}>
                  {cleared ? '清空' : `${sign}${fmtMoney(log.amount)}`}
                </span>
              </div>
            );
          })
        ) : (
          <div className="muted">本月还没有修改</div>
        )}
      </div>

      </>}
      {!readOnly && !historical && card && (
        <CardManageBar
          cardId={id}
          name={card.name}
          initialBalance={card.initialBalance}
          showInitial
          isFundCash={card.isFundCash}
          onDeleted={() => navigate('/savings')}
        />
      )}
    </div>
  );
}
