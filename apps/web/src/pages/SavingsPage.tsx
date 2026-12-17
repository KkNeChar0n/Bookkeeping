import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBookkeepingStart, useCards, useSavingsList } from '../api/hooks';
import { fmtMoney, fmtSigned } from '../lib/format';
import { fromCents } from '../domain/money';
import type { Card } from '../api/types';
import { BookkeepingScopeNotice } from '../components/BookkeepingScopeNotice';
import { useLedgerView } from '../components/LedgerProvider';

export function SavingsPage() {
  const cards = useCards();
  const savings = (cards.data ?? []).filter((c) => c.type === 'SAVINGS');
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    if (savings.length && !savings.find((c) => c.id === openId)) setOpenId(savings[0].id);
  }, [savings, openId]);

  return (
    <div>
      <h1 className="page-title">储蓄</h1>
      <BookkeepingScopeNotice />
      <div className="muted date-hint" style={{ textAlign: 'left', marginBottom: 12 }}>
        每月给每张储蓄卡填写真实余额；卡片之间移动资金后，直接更新各卡余额即可。
      </div>

      {savings.length ? (
        <div className="stack">
          {savings.map((c) => (
            <SavingsRow
              key={c.id}
              card={c}
              open={openId === c.id}
              onToggle={() => setOpenId(openId === c.id ? null : c.id)}
            />
          ))}
        </div>
      ) : (
        <div className="card muted">还没有储蓄卡，去「记账」页右上角 ⚙️ 设置里新建。</div>
      )}
    </div>
  );
}

function SavingsRow({ card, open, onToggle }: { card: Card; open: boolean; onToggle: () => void }) {
  const list = useSavingsList(card.id); // 按月倒序
  const start = useBookkeepingStart().data;
  const opening = start?.annualOpening && start.openingSavings.find((row) => row.cardId === card.id);
  const { archivedYear } = useLedgerView();
  const readOnly = archivedYear !== null;
  const navigate = useNavigate();
  const rows = (list.data ?? []).filter((row) => archivedYear === null || row.month.startsWith(String(archivedYear)));
  const current = rows[0]?.amount ?? (opening ? fromCents(opening.amount) : undefined);

  return (
    <div className={`stack-item${open ? ' open' : ''}`}>
      <div className="stack-head" onClick={onToggle}>
        <div className="stack-name">
          <span>{card.name}</span>
          <span className="type-tag">{card.isFundCash ? '基金资金卡' : '储蓄卡'}</span>
        </div>
        <div className="stack-nums">
          <span>{current !== undefined ? fmtMoney(current) : '未填'}</span>
          <span className="muted">{open ? '▾' : '▸'}</span>
        </div>
      </div>

      {open && (
        <div className="card-detail">
          {rows.length ? (
            rows.map((r, i) => {
              const prev = rows[i + 1]; // 更早一个月
              const delta = prev ? Number(r.amount) - Number(prev.amount) : null;
              return (
                <div className="kv" key={r.id}>
                  <span>{r.month}</span>
                  <span>
                    <b>{fmtMoney(r.amount)}</b>
                    {delta !== null && (
                      <span className={`ml ${delta >= 0 ? 'pos' : 'neg'}`}>
                        {' '}
                        环比 {fmtSigned(delta)}
                      </span>
                    )}
                  </span>
                </div>
              );
            })
          ) : !opening && (
            <div className="muted">还没有记录</div>
          )}
          {opening && <div className="kv"><span>{start?.startDate} 期初</span><b>{fmtMoney(fromCents(opening.amount))}</b></div>}
          <button className="mini mt" onClick={() => navigate(`/savings/${card.id}`)}>
            {readOnly ? '查看详情' : '填写 / 编辑'}
          </button>
        </div>
      )}
    </div>
  );
}
