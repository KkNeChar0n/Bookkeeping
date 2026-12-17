import { useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  useAddBudgetDetail,
  useBookkeepingStart,
  useBudgetCurrentMonth,
  useCards,
  useCategories,
  useDeleteBudgetDetail,
} from '../api/hooks';
import { fmtMoney } from '../lib/format';
import { BookkeepingScopeNotice } from '../components/BookkeepingScopeNotice';
import { limitPeriod, useLedgerDates, useLedgerView } from '../components/LedgerProvider';

type Mode = 'idle' | 'IN' | 'EXPENSE';
const THRESH = 60;
const KIND_LABEL: Record<'IN' | 'OUT' | 'EXPENSE' | 'TRANSFER_IN', string> = {
  IN: '收入',
  OUT: '调出',
  EXPENSE: '支出',
  TRANSFER_IN: '调入',
};

export function BudgetEditPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const cards = useCards();
  const card = cards.data?.find((c) => c.id === id);
  const categories = useCategories();
  const addDetail = useAddBudgetDetail();
  const delDetail = useDeleteBudgetDetail();

  const { month: initialMonth, minMonth, maxMonth } = useLedgerDates();
  const readOnly = useLedgerView().archivedYear !== null;
  const [month, setMonth] = useState(limitPeriod(params.get('month') || initialMonth, minMonth, maxMonth));
  const startDate = useBookkeepingStart().data?.startDate;
  const historical = !!startDate && month < startDate.slice(0, 7);
  const view = useBudgetCurrentMonth(id, month);
  const v = view.data;

  const [mode, setMode] = useState<Mode>('idle');
  const [drag, setDrag] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const start = useRef<{ x: number; y: number } | null>(null);
  const gestureRef = useRef(false);
  const submittingRef = useRef(false);
  if (readOnly) return <Navigate to={'/budget/' + id} replace />;

  if (card?.isFundCash) {
    return (
      <div>
        <button className="ghost" onClick={() => navigate('/budget')}>
          ‹ 预算
        </button>
        <div className="card muted mt">基金资金卡不参与预算收支。</div>
      </div>
    );
  }

  const reset = () => {
    setMode('idle');
    setAmount('');
    setCategory('');
    setNote('');
    setDrag(0);
  };

  const submit = async (kind: 'IN' | 'EXPENSE') => {
    if (historical) return;
    if (submittingRef.current) return;
    if (!amount || Number(amount) <= 0) {
      setMsg('请先填写金额');
      return;
    }
    submittingRef.current = true;
    try {
      await addDetail.mutateAsync({ cardId: id, month, kind, category: category || undefined, label: note, amount });
      setMsg(`已记${KIND_LABEL[kind]}`);
      reset();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '提交失败');
    } finally {
      submittingRef.current = false;
    }
  };

  const onDown = (e: React.PointerEvent) => {
    start.current = { x: e.clientX, y: e.clientY };
    gestureRef.current = true;
    setDragging(true);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!gestureRef.current || !start.current) return;
    const mx = e.clientX - start.current.x;
    const my = e.clientY - start.current.y;
    if (Math.abs(mx) > Math.abs(my)) setDrag(Math.max(-120, Math.min(120, mx)));
  };
  const onUp = (e: React.PointerEvent) => {
    setDragging(false);
    if (!gestureRef.current || !start.current) return;
    gestureRef.current = false;
    const mx = e.clientX - start.current.x;
    const my = e.clientY - start.current.y;
    start.current = null;
    setDrag(0);
    if (Math.abs(mx) < Math.abs(my)) return; // 竖向滑动忽略
    if (mode === 'idle') {
      if (mx > THRESH) setMode('IN');
      else if (mx < -THRESH) setMode('EXPENSE');
      return;
    }
    if (mode === 'IN' && mx > THRESH) return void submit('IN');
    if (mode === 'EXPENSE' && mx < -THRESH) return void submit('EXPENSE');
    if (Math.abs(mx) > THRESH) reset(); // 反向滑动=取消
  };

  const catList = mode === 'IN' ? (categories.data?.income ?? []) : mode === 'EXPENSE' ? (categories.data?.expense ?? []) : [];
  const hint =
    mode === 'idle'
      ? '右滑记收入 →　← 左滑记支出'
      : mode === 'IN'
        ? '填好后，再次右滑确认收入 →'
        : '← 填好后，再次左滑确认支出';
  const cardCls = mode === 'IN' ? 'income' : mode === 'EXPENSE' ? 'expense' : '';

  return (
    <div>
      <div className="detail-header">
        <button className="ghost" onClick={() => navigate(`/budget/${id}`)}>
          ‹ 返回
        </button>
        <div className="detail-title">
          <strong>{card?.name ?? '储蓄卡'}</strong>
          <span className="type-tag">记收支</span>
        </div>
        <span style={{ width: 40 }} />
      </div>

      <div className="card">
        <div className="field" style={{ margin: 0 }}>
          <label>月份</label>
          <input type="month" min={minMonth} max={maxMonth} value={month}
            onChange={(e) => e.target.value && setMonth(limitPeriod(e.target.value, minMonth, maxMonth))} />
        </div>
      </div>

      <BookkeepingScopeNotice month={month} />
      {!historical && <>
      <div
        className={`swipe-card fill ${cardCls}`}
        style={{ transform: `translateX(${drag}px)`, transition: dragging ? 'none' : undefined }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={onUp}
      >
        <div className="swipe-balance">
          <span className="muted">{month} · 预期余额</span>
          <div className="big">{v ? fmtMoney(v.expected) : '—'}</div>
        </div>

        {mode !== 'idle' && (
          <div className="swipe-form" onPointerDown={(e) => e.stopPropagation()}>
            {catList.length > 0 && (
              <div className="chips">
                {catList.map((c) => (
                  <button key={c} className={`chip${category === c ? ' active' : ''}`} onClick={() => setCategory(c)}>
                    {c}
                  </button>
                ))}
              </div>
            )}
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              placeholder="金额"
              value={amount}
              autoFocus
              onChange={(e) => setAmount(e.target.value)}
              style={{ marginBottom: 8 }}
            />
            <input placeholder="备注（可选）" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        )}
        <div className="swipe-hint">{hint}</div>

        <div className="divider" />
        <div className="detail-sub">本月明细</div>
        {v && v.details.length ? (
          v.details.map((d) => (
            <div className="tx" key={d.id}>
              <div>
                <div>{d.label}</div>
                <div className="meta">
                  {KIND_LABEL[d.kind]}
                  {d.category && d.category !== d.label ? ` · ${d.category}` : ''}
                </div>
              </div>
              <div className="row-between">
                <span className={`amt ${d.kind === 'IN' || d.kind === 'TRANSFER_IN' ? 'in' : 'out'}`}>
                  {d.kind === 'IN' || d.kind === 'TRANSFER_IN' ? '+' : '−'}
                  {fmtMoney(d.amount)}
                </span>
                <button className="ghost" onPointerDown={(e) => e.stopPropagation()} onClick={() => delDetail.mutate(d.id)}>
                  ✕
                </button>
              </div>
            </div>
          ))
        ) : (
          <div className="muted">本月还没有明细</div>
        )}
      </div>

      {mode !== 'idle' && (
        <button className="ghost mt" onClick={reset}>
          取消
        </button>
      )}
      {msg && <div className="muted mt">{msg}</div>}
      </>}
    </div>
  );
}
