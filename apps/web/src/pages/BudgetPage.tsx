import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBookkeepingStart, useBudgetCurrentMonth, useCards } from '../api/hooks';
import { fmtMoney } from '../lib/format';
import type { Card } from '../api/types';
import { BookkeepingScopeNotice } from '../components/BookkeepingScopeNotice';
import { useLedgerDates, useLedgerView } from '../components/LedgerProvider';

export function BudgetPage() {
  const cards = useCards();
  const readOnly = useLedgerView().archivedYear !== null;
  const start = useBookkeepingStart().data;
  const automatic = !!start?.annualOpening && 'automatic' in start.annualOpening;
  const savings = (cards.data ?? []).filter((c) => c.type === 'SAVINGS' && !c.isFundCash);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    if (savings.length && !savings.find((c) => c.id === openId)) setOpenId(savings[0].id);
  }, [savings, openId]);

  return (
    <div>
      <h1 className="page-title">预算</h1>
      <BookkeepingScopeNotice />
      <div className="muted date-hint" style={{ textAlign: 'left', marginBottom: 4 }}>
        {readOnly ? '点开查看月度预算，进入详情可切换月份。' : '点开看本月预算，再点一次进入详情（左右滑切月、记收支）。'}
      </div>
      <div className="muted date-hint" style={{ textAlign: 'left', marginBottom: 12, fontSize: 12 }}>
        {automatic && !readOnly ? '在储蓄卡预算详情的「期初调整」填写本年预算期初。' : start?.manualOpening
          ? '预算期初是已包含起账基金市值的一次性总资产起点；不要再随基金变化调整期初。单卡预算不一定等于银行卡余额，请在统计中查看总资产对账。'
          : '预算为每月最后一天的存储金额'}
      </div>

      {savings.length ? (
        <div className="stack">
          {savings.map((c) => (
            <BudgetListItem
              key={c.id}
              card={c}
              open={openId === c.id}
              onOpen={() => setOpenId(c.id)}
            />
          ))}
        </div>
      ) : (
        <div className="card muted">还没有储蓄卡。去「储蓄」页添加。</div>
      )}
    </div>
  );
}

function BudgetListItem({ card, open, onOpen }: { card: Card; open: boolean; onOpen: () => void }) {
  const navigate = useNavigate();
  const { month } = useLedgerDates();
  const view = useBudgetCurrentMonth(open ? card.id : '', month);
  const v = view.data;

  const income = v ? v.details.filter((d) => d.kind === 'IN').reduce((s, d) => s + Number(d.amount), 0) : 0;
  const expense = v ? v.details.filter((d) => d.kind === 'EXPENSE').reduce((s, d) => s + Number(d.amount), 0) : 0;

  // 折叠→展开；已展开→进详情
  const onClick = () => (open ? navigate(`/budget/${card.id}`) : onOpen());

  return (
    <div className={`stack-item${open ? ' open' : ''}`} onClick={onClick}>
      <div className="stack-head">
        <div className="stack-name">
          <span>{card.name}</span>
          <span className="type-tag">储蓄卡</span>
        </div>
        <span className="muted">{open ? '再点进入 ›' : '▸'}</span>
      </div>
      {open && (
        <div className="card-detail">
          <div className="kv">
            <span>本月（{month}）预期收入</span>
            <span className="pos">{fmtMoney(income)}</span>
          </div>
          <div className="kv">
            <span>预期支出</span>
            <span className="neg">{fmtMoney(expense)}</span>
          </div>
          <div className="kv">
            <span>期初</span>
            <span>{fmtMoney(card.initialBalance)}</span>
          </div>
          <div className="kv">
            <span>预期余额</span>
            <b>{v ? fmtMoney(v.expected) : '—'}</b>
          </div>
        </div>
      )}
    </div>
  );
}
