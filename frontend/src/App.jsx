import { Routes, Route, Navigate } from 'react-router-dom';
import { PrivateRoute } from './components/PrivateRoute.jsx';
import Layout from './components/Layout.jsx';
import { PullToRefreshProvider } from './context/PullToRefreshContext.jsx';
import Login from './pages/Login.jsx';
import PartnerJoin from './pages/PartnerJoin.jsx';
import ForgotPassword from './pages/ForgotPassword.jsx';
import ResetPassword from './pages/ResetPassword.jsx';
import AcceptInvite from './pages/AcceptInvite.jsx';
import LegalDocument from './pages/LegalDocument.jsx';
import JournalVerify from './pages/JournalVerify.jsx';
import NoticeAudit from './pages/NoticeAudit.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Clients from './pages/Clients.jsx';
import Leads from './pages/Leads.jsx';
import Visits from './pages/Visits.jsx';
import Finance from './pages/Finance.jsx';
import Supplies from './pages/Supplies.jsx';
import Services from './pages/Services.jsx';
import Checklists from './pages/Checklists.jsx';
import Knowledge from './pages/Knowledge.jsx';
import Security from './pages/Security.jsx';
import Users from './pages/Users.jsx';
import FeatureFrozen from './pages/FeatureFrozen.jsx';
import Dossier from './pages/Dossier.jsx';
import Settings from './pages/Settings.jsx';
import Feedback from './pages/Feedback.jsx';
import More from './pages/More.jsx';
import Subscription from './pages/Subscription.jsx';
import Support from './pages/Support.jsx';
import Deadlines from './pages/Deadlines.jsx';
import Notifications from './pages/Notifications.jsx';
import Opening from './pages/Opening.jsx';
import Network from './pages/Network.jsx';
import JoinNetwork from './pages/JoinNetwork.jsx';
import NetworkTasks from './pages/NetworkTasks.jsx';
import NetworkReport from './pages/NetworkReport.jsx';
import NetworkStandards from './pages/NetworkStandards.jsx';
import PointStandards from './pages/PointStandards.jsx';
import MonthlyCheck from './pages/MonthlyCheck.jsx';
import OutsideWatch from './pages/OutsideWatch.jsx';
import MyPoints from './pages/MyPoints.jsx';
import BusinessStatusTransition from './pages/BusinessStatusTransition.jsx';
import PhotoReports from './pages/PhotoReports.jsx';
import Help from './pages/Help.jsx';
import CaseGuide from './pages/CaseGuide.jsx';
import AiAdvisor from './pages/AiAdvisor.jsx';
import AnonymousAudit from './pages/AnonymousAudit.jsx';
import PublicLeadForm from './pages/PublicLeadForm.jsx';
import PublicAuditForm from './pages/PublicAuditForm.jsx';
import YandexCardAudit from './pages/YandexCardAudit.jsx';
import Partner from './pages/Partner.jsx';
import ReadyPack from './pages/ReadyPack.jsx';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/partner-join" element={<PartnerJoin />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password/:token" element={<ResetPassword />} />
      <Route path="/invite/:token" element={<AcceptInvite />} />
      <Route path="/join-network/:code" element={<JoinNetwork />} />
      <Route path="/legal/:key" element={<LegalDocument />} />
      <Route path="/j/:token" element={<JournalVerify />} />
      {/* Разовый аудит без регистрации (19.08.2026) — публичный, вне
          PrivateRoute/Layout, своя авторизация (гостевой JWT в замыкании
          страницы, не в общем localStorage), см. AnonymousAudit.jsx. */}
      <Route path="/audit" element={<AnonymousAudit />} />
      {/* Готовое заключение без теста (23.12.2026) — свой экран, без меню кабинета. */}
      <Route path="/gotovoe" element={<ReadyPack />} />
      <Route path="/notice-audit" element={<NoticeAudit />} />
      {/* Публичная форма приёма заявок (20.08.2026) — вне PrivateRoute/Layout,
          та же логика, что у /audit выше, см. PublicLeadForm.jsx. */}
      <Route path="/l/:token" element={<PublicLeadForm />} />
      {/* Проверка точки по ссылке от сети, без аккаунта (17.10.2026). */}
      <Route path="/a/:token" element={<PublicAuditForm />} />
      {/* Бесплатный аудит карточки Яндекс.Карт без регистрации (23.08.2026) —
          вне PrivateRoute/Layout, без токена вовсе, см. YandexCardAudit.jsx. */}
      <Route path="/karta-audit" element={<YandexCardAudit />} />
      <Route
        path="/"
        element={
          <PrivateRoute>
            <PullToRefreshProvider>
              <Layout />
            </PullToRefreshProvider>
          </PrivateRoute>
        }
      >
        <Route index element={<Dashboard />} />
        {/* Разбор ситуации / ветки S1+ (09.11.2026) — бесплатно, без ИИ */}
        <Route path="cases" element={<CaseGuide />} />
        <Route
          path="clients"
          element={
            <PrivateRoute requireModule="clients">
              <Clients />
            </PrivateRoute>
          }
        />
        <Route
          path="leads"
          element={
            <PrivateRoute requireModule="leads">
              <Leads />
            </PrivateRoute>
          }
        />
        <Route
          path="visits"
          element={
            <PrivateRoute requireModule="visits">
              <Visits />
            </PrivateRoute>
          }
        />
        <Route path="finance" element={<Finance />} />
        <Route
          path="ai-advisor"
          element={
            <PrivateRoute ownerOnly>
              <AiAdvisor />
            </PrivateRoute>
          }
        />
        {/* Отдельная страница ассистента заменена плавающим виджетом
            (20.08.2026, Layout.jsx → AiAssistantWidget.jsx) — старая ссылка
            на всякий случай не 404-ит, а просто ведёт на главную. */}
        <Route path="ai-assistant" element={<Navigate to="/" replace />} />
        <Route path="supplies" element={<Supplies />} />
        <Route
          path="services"
          element={
            <PrivateRoute managementOnly>
              <Services />
            </PrivateRoute>
          }
        />
        <Route path="shift" element={<Checklists />} />
        <Route path="knowledge" element={<Knowledge />} />
        <Route
          path="security"
          element={
            <PrivateRoute ownerOnly>
              <Security />
            </PrivateRoute>
          }
        />
        <Route
          path="team"
          element={
            <PrivateRoute managementOnly>
              <Users />
            </PrivateRoute>
          }
        />
        <Route
          path="feedback"
          element={
            <PrivateRoute managementOnly>
              <Feedback />
            </PrivateRoute>
          }
        />
        <Route path="settings" element={<Settings />} />
        <Route path="subscription" element={<Subscription />} />
        <Route
          path="partner"
          element={
            <PrivateRoute ownerOnly>
              <Partner />
            </PrivateRoute>
          }
        />
        <Route path="support" element={<Support />} />
        <Route path="deadlines" element={<Deadlines />} />
        <Route path="notifications" element={<Notifications />} />
        <Route
          path="network"
          element={
            <PrivateRoute managementOnly>
              <Network />
            </PrivateRoute>
          }
        />
        <Route
          path="my-points"
          element={
            <PrivateRoute managementOnly>
              <MyPoints />
            </PrivateRoute>
          }
        />
        <Route
          path="network-report"
          element={
            <PrivateRoute managementOnly>
              <NetworkReport />
            </PrivateRoute>
          }
        />
        <Route
          path="monthly-check"
          element={
            <PrivateRoute managementOnly>
              <MonthlyCheck />
            </PrivateRoute>
          }
        />
        {/* «Ваш бизнес снаружи» (22.10.2026) — только владелец; раздел за
            флагом на бэкенде (outside-watch.routes.js отвечает 404). */}
        <Route
          path="outside"
          element={
            <PrivateRoute ownerOnly>
              <OutsideWatch />
            </PrivateRoute>
          }
        />
        <Route
          path="network/standards"
          element={
            <PrivateRoute managementOnly>
              <NetworkStandards />
            </PrivateRoute>
          }
        />
        <Route
          path="network-standards"
          element={
            <PrivateRoute managementOnly>
              <PointStandards />
            </PrivateRoute>
          }
        />
        <Route
          path="network-tasks"
          element={
            <PrivateRoute managementOnly>
              <NetworkTasks />
            </PrivateRoute>
          }
        />
        <Route
          path="opening"
          element={
            <PrivateRoute managementOnly>
              <Opening />
            </PrivateRoute>
          }
        />
        <Route
          path="business-status/:transitionKey"
          element={
            <PrivateRoute ownerOnly>
              <BusinessStatusTransition />
            </PrivateRoute>
          }
        />
        {/* Раздел заморожен 05.08.2026 (владелец: до легализации электронных
            журналов) — Journals.jsx больше никуда не подключён, но не удалён
            на случай, если понадобится включить обратно. */}
        <Route path="journals" element={<FeatureFrozen />} />
        <Route path="photo-reports" element={<PhotoReports />} />
        <Route
          path="dossier"
          element={
            <PrivateRoute managementOnly>
              <Dossier />
            </PrivateRoute>
          }
        />
        <Route path="more" element={<More />} />
        <Route path="help" element={<Help />} />
      </Route>
    </Routes>
  );
}
