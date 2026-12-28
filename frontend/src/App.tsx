import { useEffect, useState } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { bootFailure } from './bridge/bootState';
import { RecoveryScreen } from './modules/recovery/RecoveryScreen';
import { AppLayout } from './layouts/AppLayout';
import { HomePage } from './modules/home/pages/HomePage';
import { SettingsPage } from './modules/settings/pages/SettingsPage';
import { ReportsPage } from './modules/reports/pages/ReportsPage';
import { CustomersPage } from './modules/customers/pages/CustomersPage';
import { RepairsPage } from './modules/devices/pages/RepairsPage';
import { InventoryPage } from './modules/inventory/pages/InventoryPage';
import { ToolsPage } from './modules/tools/pages/ToolsPage';
import { SuppliersPage } from './modules/suppliers/pages/SuppliersPage';
import { CapitalPage } from './modules/treasury/pages/CapitalPage';
import { ProfitsPage } from './modules/treasury/pages/ProfitsPage';

// FROZEN FILE (routes for all sections are pre-registered; sections only replace their own page files).
// HashRouter: works when Electron loads the built app from file:// (no server-side routing needed)
export function App() {
  // The only gate in front of the app: if the data cannot be opened there is nothing to browse, and the one screen that
  // matters is the way back. It is not a settings panel and cannot be reached from anywhere else.
  const [failure, setFailure] = useState<{ stage: string; message: string } | null>(null);
  useEffect(() => {
    const f = bootFailure();
    if (f) { setFailure(f); return; }
    // the bridge opens the database on the first request: ask for something harmless and see whether it answers
    void fetch('/settings').then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); })
      .catch(() => setFailure(bootFailure() ?? { stage: 'OPEN', message: 'تعذّر فتح البيانات.' }));
  }, []);
  if (failure) {
    // The stage and raw message are for the log only; the customer gets one clear sentence.
    console.warn('[FixManager] boot failure', failure.stage, failure.message);
    return <RecoveryScreen reason="تعذّر فتح بياناتك. يمكنك استعادتها من آخر نسخة احتياطية محفوظة على الجهاز." />;
  }
  return (
    <HashRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
          <Route path="repairs" element={<RepairsPage />} />
          <Route path="inventory" element={<InventoryPage />} />
          <Route path="tools" element={<ToolsPage />} />
          <Route path="customers" element={<CustomersPage />} />
          <Route path="suppliers" element={<SuppliersPage />} />
          <Route path="capital" element={<CapitalPage />} />
          <Route path="profits" element={<ProfitsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}
