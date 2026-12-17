import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useLedgerView } from './LedgerProvider';

const tabs = [
  { to: '/budget', label: '预算', ico: '📊' },
  { to: '/savings', label: '储蓄', ico: '🏦' },
  { to: '/', label: '记账', ico: '✏️', end: true, center: true },
  { to: '/fund', label: '基金', ico: '📈' },
  { to: '/summary', label: '统计', ico: '🧮' },
];

export function Layout() {
  const ledger = useLedgerView();
  const navigate = useNavigate();
  return (
    <div className="shell">
      <div className="app">
        {ledger.archivedYear !== null && (
          <div className="ledger-archive-banner">
            <strong>{ledger.archivedYear} 年账本 · 只读</strong>
            <button className="mini" onClick={() => { ledger.switchYear(null); navigate('/settings'); }}>
              返回当前账本
            </button>
          </div>
        )}
        <Outlet key={ledger.cacheKey} />
      </div>
      <nav className="bottom-nav">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            className={({ isActive }) =>
              `${isActive ? 'active' : ''}${t.center ? ' center' : ''}`
            }
          >
            <span className="ico">{t.ico}</span>
            <span>{t.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
