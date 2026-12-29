import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell, RequireAuth } from './components/AppShell';
import { ToastProvider } from './components/ui';
import { AuthProvider } from './lib/auth';
import LandingPage from './features/shared/LandingPage';
import InstallPage from './features/shared/InstallPage';
import NotFoundPage from './features/shared/NotFoundPage';
import LoginPage from './features/auth/LoginPage';
import RegisterPage from './features/auth/RegisterPage';
import DashboardPage from './features/dashboard/DashboardPage';
import CustomerMenuPage from './features/customer/CustomerMenuPage';
import OrderTrackingPage from './features/customer/OrderTrackingPage';
import PublicInvoicePage from './features/customer/PublicInvoicePage';
import DeliveryTrackingPage from './features/customer/DeliveryTrackingPage';
import KioskPage from './features/kiosk/KioskPage';
import PosPage from './features/pos/PosPage';
import OrdersPage from './features/pos/OrdersPage';
import InvoicesPage from './features/pos/InvoicesPage';
import KdsPage from './features/kitchen/KdsPage';
import KitchenAnalyticsPage from './features/kitchen/KitchenAnalyticsPage';
import WaiterPage from './features/waiter/WaiterPage';
import RequestsPage from './features/waiter/RequestsPage';
import MenuAdminPage from './features/admin/MenuAdminPage';
import TablesPage from './features/admin/TablesPage';
import BranchesPage from './features/admin/BranchesPage';
import StaffPage from './features/admin/StaffPage';
import SettingsPage from './features/admin/SettingsPage';
import NotificationsPage from './features/admin/NotificationsPage';
import ReportsPage from './features/admin/ReportsPage';
import AiPage from './features/admin/AiPage';
import InventoryPage from './features/inventory/InventoryPage';
import CrmPage from './features/crm/CrmPage';
import ReservationsPage from './features/reservations/ReservationsPage';
import DeliveryPage from './features/delivery/DeliveryPage';
import PlatformPage from './features/platform/PlatformPage';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 15_000, refetchOnWindowFocus: false } },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/install" element={<InstallPage />} />
              <Route path="/m/:qrToken" element={<CustomerMenuPage />} />
              <Route path="/t/:tableCode" element={<CustomerMenuPage />} />
              <Route path="/o/:token" element={<OrderTrackingPage />} />
              <Route path="/i/:token" element={<PublicInvoicePage />} />
              <Route path="/track/:token" element={<DeliveryTrackingPage />} />
              <Route path="/k/:branchId?" element={<KioskPage />} />
              <Route path="/app" element={<RequireAuth><AppShell /></RequireAuth>}>
                <Route index element={<Navigate to="dashboard" replace />} />
                <Route path="dashboard" element={<DashboardPage />} />
                <Route path="pos" element={<PosPage />} />
                <Route path="orders" element={<OrdersPage />} />
                <Route path="invoices" element={<InvoicesPage />} />
                <Route path="kds" element={<KdsPage />} />
                <Route path="analytics" element={<KitchenAnalyticsPage />} />
                <Route path="waiter" element={<WaiterPage />} />
                <Route path="requests" element={<RequestsPage />} />
                <Route path="menu" element={<MenuAdminPage />} />
                <Route path="tables" element={<TablesPage />} />
                <Route path="branches" element={<BranchesPage />} />
                <Route path="staff" element={<StaffPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="reports" element={<ReportsPage />} />
                <Route path="ai" element={<AiPage />} />
                <Route path="inventory" element={<InventoryPage />} />
                <Route path="crm" element={<CrmPage />} />
                <Route path="reservations" element={<ReservationsPage />} />
                <Route path="delivery" element={<DeliveryPage />} />
                <Route path="platform" element={<PlatformPage />} />
              </Route>
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
