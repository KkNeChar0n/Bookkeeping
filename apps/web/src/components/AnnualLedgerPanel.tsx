import { useQuery } from '@tanstack/react-query';
import { annualLedgerService } from '../services/annualLedger.service';
import { useLedgerView } from './LedgerProvider';

export function AnnualLedgerPanel() {
  const ledger = useLedgerView();
  const years = useQuery({
    queryKey: ['annual-ledger-years', ledger.generation, ledger.checkedYear],
    queryFn: () => annualLedgerService.list(),
  });

  return (
    <section aria-label="年度账本">
      <h2 className="section-title">年度账本</h2>
      <div className="card">
        {years.isPending && <div className="muted">正在读取年度…</div>}
        {years.isError && <div className="warn" role="alert">无法读取年度账本</div>}
        {years.data && (
          <label className="field">
            查看年份
            <select value={ledger.archivedYear ?? ''} onChange={(event) => {
              ledger.switchYear(event.target.value ? Number(event.target.value) : null);
            }}>
              <option value="">{years.data.activeYear} 年（当前账本）</option>
              {years.data.archives.map((year) => <option key={year} value={year}>{year} 年（只读）</option>)}
            </select>
          </label>
        )}
      </div>
    </section>
  );
}
