import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ConsumptionPage } from './pages/ConsumptionPage';
import { DailyPage } from './pages/DailyPage';
import { BudgetPage } from './pages/BudgetPage';
import { BudgetCardPage } from './pages/BudgetCardPage';
import { BudgetEditPage } from './pages/BudgetEditPage';
import { SavingsPage } from './pages/SavingsPage';
import { SavingsCardPage } from './pages/SavingsCardPage';
import { FundPage } from './pages/FundPage';
import { SummaryPage } from './pages/SummaryPage';
import { SettingsPage } from './pages/SettingsPage';
import { LedgerProvider } from './components/LedgerProvider';

export function App() {
  return (
    <HashRouter>
      <LedgerProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<DailyPage />} />
            <Route path="/consume" element={<ConsumptionPage />} />
            <Route path="/budget" element={<BudgetPage />} />
            <Route path="/budget/:id" element={<BudgetCardPage />} />
            <Route path="/budget/:id/edit" element={<BudgetEditPage />} />
            <Route path="/savings" element={<SavingsPage />} />
            <Route path="/savings/:id" element={<SavingsCardPage />} />
            <Route path="/fund" element={<FundPage />} />
            <Route path="/summary" element={<SummaryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </LedgerProvider>
    </HashRouter>
  );
}
