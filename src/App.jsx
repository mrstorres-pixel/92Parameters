import React, { lazy, useEffect, useState } from 'react';
import { HashRouter, Routes, Route } from 'react-router-dom';
import { useAuthStore } from './stores/authStore';
import { ToastProvider } from './components/common/Toast';
import { seedDatabase } from './utils/seedData';
import MainLayout from './components/layout/MainLayout';
import LoginScreen from './pages/LoginScreen';
import PageLoader from './components/layout/PageLoader';

// Download each workspace only when it is opened, keeping the PIN screen small.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const PointOfSale = lazy(() => import('./pages/PointOfSale'));
const ProductManagement = lazy(() => import('./pages/ProductManagement'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Ingredients = lazy(() => import('./pages/Ingredients'));
const TimeTracking = lazy(() => import('./pages/TimeTracking'));
const CashManagement = lazy(() => import('./pages/CashManagement'));
const BusinessReport = lazy(() => import('./pages/BusinessReport'));
const TransactionReport = lazy(() => import('./pages/TransactionReport'));
const VoidLog = lazy(() => import('./pages/VoidLog'));
const StaffManagement = lazy(() => import('./pages/StaffManagement'));
const CustomerMembership = lazy(() => import('./pages/CustomerMembership'));
const MemberPortal = lazy(() => import('./pages/MemberPortal'));
const AuditLog = lazy(() => import('./pages/AuditLog'));
const Maintenance = lazy(() => import('./pages/Maintenance'));
const Kitchen = lazy(() => import('./pages/Kitchen'));

export default function App() {
  const currentStaff = useAuthStore(s => s.currentStaff);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    seedDatabase().then(() => setReady(true));
  }, []);

  if (!ready) return (
    <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-primary)', color: 'var(--accent)', fontFamily: 'Playfair Display, serif', fontSize: '1.5rem' }}>
      Loading 92Parameters...
    </div>
  );

  const isPublicMemberPage = window.location.hash.startsWith('#/member/');

  if (isPublicMemberPage) return (
    <ToastProvider>
      <HashRouter>
        <Routes>
          <Route path="/member/:code" element={<PageLoader><MemberPortal /></PageLoader>} />
        </Routes>
      </HashRouter>
    </ToastProvider>
  );

  if (!currentStaff) return (
    <ToastProvider><LoginScreen /></ToastProvider>
  );

  return (
    <ToastProvider>
      <HashRouter>
        <Routes>
          <Route element={<MainLayout />}>
            <Route path="/kitchen" element={<Kitchen />} />
            <Route path="/" element={<Dashboard />} />
            <Route path="/pos" element={<PointOfSale />} />
            <Route path="/products" element={<ProductManagement />} />
            <Route path="/inventory" element={<Inventory />} />
            <Route path="/ingredients" element={<Ingredients />} />
            <Route path="/time-tracking" element={<TimeTracking />} />
            <Route path="/cash" element={<CashManagement />} />
            <Route path="/reports" element={<BusinessReport />} />
            <Route path="/transactions" element={<TransactionReport />} />
            <Route path="/voids" element={<VoidLog />} />
            <Route path="/staff" element={<StaffManagement />} />
            <Route path="/customers" element={<CustomerMembership />} />
            <Route path="/member/:code" element={<MemberPortal />} />
            <Route path="/audit" element={<AuditLog />} />
            <Route path="/maintenance" element={<Maintenance />} />
          </Route>
        </Routes>
      </HashRouter>
    </ToastProvider>
  );
}
