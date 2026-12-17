import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toCents, fromCents } from '../domain/money';
import { fmtMoney, fmtSigned } from '../lib/format';
import { annualLedgerService } from '../services/annualLedger.service';
import { useLedgerView } from './LedgerProvider';

type Preview = Awaited<ReturnType<typeof annualLedgerService.preview>>;
type CardAmounts = { actual: string; budget: string };
const empty: CardAmounts = { actual: '', budget: '' };

function Reference({ value }: { value: Preview['fundReference'] }) {
  return <small className="muted">{value?.amount == null ? '无可用参考'
    : '参考 ' + value.period + ' · ' + fmtMoney(value.amount)}</small>;
}

export function AnnualLedgerPanel() {
  const ledger = useLedgerView();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const years = useQuery({
    queryKey: ['annual-ledger-years', ledger.generation],
    queryFn: () => annualLedgerService.list(),
  });
  const [selected, setSelected] = useState<number | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [amounts, setAmounts] = useState<Record<string, CardAmounts>>({});
  const [fund, setFund] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const year = selected ?? years.data?.suggested;

  const openPreview = async () => {
    if (year === undefined || busy) return;
    setBusy(true);
    setError('');
    setReview(false);
    try {
      setPreview(await annualLedgerService.preview(year));
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取年度账本');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!preview || busy) return;
    setBusy(true);
    setError('');
    try {
      await annualLedgerService.close({
        year: preview.year, version: preview.version, fund,
        cards: preview.cards.map((card) => ({ id: card.id, ...(amounts[card.id] ?? empty) })),
      });
      setReview(false);
      setPreview(null);
      await queryClient.invalidateQueries();
      navigate('/summary');
    } catch (e) {
      setError(e instanceof Error ? e.message : '结转失败，请重新预览');
    } finally {
      setBusy(false);
    }
  };

  const sum = (kind: 'budget' | 'actual') => (preview?.cards ?? []).reduce((total, card) =>
    total + (kind === 'budget' && card.isFundCash ? 0 : toCents((amounts[card.id] ?? empty)[kind])), 0);
  const budget = review ? sum('budget') : 0;
  const actual = review ? sum('actual') + toCents(fund) : 0;
  const archivedPeriod = preview && (preview.firstYear === preview.year ? String(preview.year)
    : String(preview.firstYear) + '–' + preview.year);

  return (
    <section aria-label="年度账本">
      <h2 className="section-title">年度账本</h2>
      <div className="card annual-ledger-panel">
        {years.isPending && <div className="muted">正在读取年度…</div>}
        {years.isError && <div className="warn" role="alert">无法读取年度账本</div>}
        {years.data && <>
          <div className="sum-row"><span>当前账本</span><b>{years.data.activeYear} 年</b></div>
          {years.data.archives.map((archiveYear) => (
            <div className="sum-row" key={archiveYear}>
              <span>{archiveYear} 年归档</span>
              {ledger.archivedYear === archiveYear ? <span className="muted">正在查看</span>
                : <button className="mini" onClick={() => ledger.switchYear(archiveYear)}>查看 {archiveYear} 年</button>}
            </div>
          ))}
          {ledger.archivedYear === null && <>
            <div className="divider" />
            {years.data.choices.length > 1 && <label className="field">
              结转年度
              <select value={year} onChange={(event) => {
                setSelected(Number(event.target.value));
                setPreview(null); setAmounts({}); setFund(''); setReview(false); setError('');
              }}>
                {years.data.choices.map((choice) => <option key={choice} value={choice}>{choice} 年</option>)}
              </select>
            </label>}
            <button className="mini" onClick={openPreview} disabled={busy}>{preview ? '刷新结转预览' : '年度结转'}</button>
          </>}
        </>}
        {ledger.archivedYear === null && preview && <div className="mt annual-opening">
          <h3>{preview.year} 年归档，{preview.year + 1} 年开账</h3>
          <p className="muted">填 {preview.cutoff} 第一次收支前的金额。消费定额、超支和结转从新年开始计算。</p>
          {!preview.canConfirm && <div className="warn" role="status">从 {preview.cutoff} 起可以确认结转。</div>}
          {review ? <>
            <div className="annual-opening-totals">
              <div><span>预算期初合计</span><b>{fmtMoney(fromCents(budget))}</b></div>
              <div><span>实际期初资产</span><b>{fmtMoney(fromCents(actual))}</b></div>
            </div>
            {actual !== budget && <div className="warn">期初差额 {fmtSigned(fromCents(actual - budget))} 会单独列入统计。</div>}
            <p className="muted">{archivedPeriod} 年的账目将归档，只读可查。已录入的新年账目会保留。</p>
            <div className="card-row-actions">
              <button className="mini" onClick={() => setReview(false)} disabled={busy}>返回修改</button>
              <button className="primary" disabled={busy || !preview.canConfirm} onClick={confirm}>归档旧账并开启新账</button>
            </div>
          </> : <form onSubmit={(event) => { event.preventDefault(); setReview(true); }}>
            {preview.cards.map((card) => {
              const entry = amounts[card.id] ?? empty;
              const update = (kind: keyof CardAmounts, value: string) =>
                setAmounts((before) => ({ ...before, [card.id]: { ...(before[card.id] ?? empty), [kind]: value } }));
              return <fieldset key={card.id} className="annual-opening-card">
                <legend>{card.name}{card.isFundCash ? '（基金资金卡）' : ''}</legend>
                <div className="annual-opening-fields">
                  <label className="field">真实储蓄余额
                    <input aria-label={card.name + '真实储蓄余额'} required type="number" step="0.01" inputMode="decimal"
                      value={entry.actual} onChange={(event) => update('actual', event.target.value)} />
                    <Reference value={card.reference} />
                  </label>
                  {!card.isFundCash && <label className="field">预算期初
                    <input aria-label={card.name + '预算期初'} required type="number" step="0.01" inputMode="decimal"
                      value={entry.budget} onChange={(event) => update('budget', event.target.value)} />
                  </label>}
                </div>
              </fieldset>;
            })}
            <label className="field annual-opening-fund">基金期初总市值
              <input required type="number" min="0" step="0.01" inputMode="decimal"
                value={fund} onChange={(event) => setFund(event.target.value)} />
              <Reference value={preview.fundReference} />
            </label>
            <p className="muted">没有持有基金填 0。预算期初合计可按全部储蓄加基金市值填写，基金资金卡现金只计一次。</p>
            <button className="primary" type="submit" disabled={busy || !preview.canConfirm}>核对新年期初</button>
          </form>}
        </div>}
        {error && <div className="warn mt" role="alert">{error}</div>}
      </div>
    </section>
  );
}
