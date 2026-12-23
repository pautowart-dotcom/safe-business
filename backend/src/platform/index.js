const express = require('express');
const authRoutes = require('./auth.routes');
const companiesRoutes = require('./companies.routes');
const branchesRoutes = require('./branches.routes');
const membershipsRoutes = require('./memberships.routes');
const modulesRoutes = require('./modules.routes');
const adminRoutes = require('./admin.routes');
const adminAiAssistantRoutes = require('./admin-ai-assistant.routes');
const adminPromoCodesRoutes = require('./admin-promo-codes.routes');
const legalRoutes = require('./legal.routes');
const supportRoutes = require('./support.routes');
const deadlinesRoutes = require('./deadlines.routes');
const myDeadlinesRoutes = require('./my-deadlines.routes');
const businessStatusRoutes = require('./business-status.routes');
const staffDocumentsRoutes = require('./staff-documents.routes');
const staffOnboardingRoutes = require('./staff-onboarding.routes');
const dailyTasksRoutes = require('./daily-tasks.routes');
const dashboardRoutes = require('./dashboard.routes');
const journalsRoutes = require('./journals.routes');
const generatedJournalsRoutes = require('./generated-journals.routes');
const dossierRoutes = require('./dossier.routes');
const pushRoutes = require('./push.routes');
const clientErrorsRoutes = require('./client-errors.routes');
const subscriptionRoutes = require('./subscription.routes');
const landingRoutes = require('./landing.routes');
const roadmapRoutes = require('./roadmap.routes');
const businessPassportRoutes = require('./businessPassport.routes');
const franchiseRoutes = require('./franchise.routes');
const addonsRoutes = require('./addons.routes');
const aiAdvisorSubscriptionRoutes = require('./ai-advisor-subscription.routes');
const anonymousAuditRoutes = require('./anonymous-audit.routes');
const leadsPublicRoutes = require('./leads-public.routes');
const yandexCardAuditRoutes = require('./yandex-card-audit.routes');
const websiteCheckRoutes = require('./website-check.routes');
const watchFeedRoutes = require('./watch-feed.routes');
const noticeAuditRoutes = require('./notice-audit.routes');
const notificationsRoutes = require('./notifications.routes');
const openingRoutes = require('./opening.routes');
const franchiseTasksRoutes = require('./franchise-tasks.routes');
const franchiseStandardsRoutes = require('./franchise-standards.routes');
const franchiseAuditPublicRoutes = require('./franchise-audit-public.routes');
const franchiseAssistantRoutes = require('./franchise-assistant.routes');
const monthlyCheckRoutes = require('./monthly-check.routes');
const myPointsRoutes = require('./my-points.routes');
const telegramWebhookRoutes = require('./telegram-webhook.routes');
const outsideWatchRoutes = require('./outside-watch.routes');
const partnerRoutes = require('./partner.routes');
const adminPartnerRoutes = require('./admin-partners.routes');
const readyPackRoutes = require('./ready-pack.routes');

const platformRouter = express.Router();
platformRouter.use('/companies', companiesRoutes);
platformRouter.use('/branches', branchesRoutes);
platformRouter.use('/memberships', membershipsRoutes);
platformRouter.use('/modules', modulesRoutes);
platformRouter.use('/admin', adminRoutes);
platformRouter.use('/admin-ai-assistant', adminAiAssistantRoutes);
platformRouter.use('/admin-promo-codes', adminPromoCodesRoutes);
platformRouter.use('/support', supportRoutes);
platformRouter.use('/deadlines', deadlinesRoutes);
platformRouter.use('/my-deadlines', myDeadlinesRoutes);
platformRouter.use('/business-status', businessStatusRoutes);
platformRouter.use('/staff-documents', staffDocumentsRoutes);
platformRouter.use('/staff-onboarding', staffOnboardingRoutes);
platformRouter.use('/daily-tasks', dailyTasksRoutes);
platformRouter.use('/dashboard', dashboardRoutes);
platformRouter.use('/journals', journalsRoutes);
platformRouter.use('/generated-journals', generatedJournalsRoutes);
platformRouter.use('/dossier', dossierRoutes);
platformRouter.use('/push', pushRoutes);
platformRouter.use('/client-errors', clientErrorsRoutes);
platformRouter.use('/subscription', subscriptionRoutes);
platformRouter.use('/landing', landingRoutes);
platformRouter.use('/roadmap', roadmapRoutes);
platformRouter.use('/business-passport', businessPassportRoutes);
platformRouter.use('/franchise', franchiseRoutes);
platformRouter.use('/addons', addonsRoutes);
platformRouter.use('/ai-advisor-subscription', aiAdvisorSubscriptionRoutes);
platformRouter.use('/anonymous-audit', anonymousAuditRoutes);
platformRouter.use('/leads-public', leadsPublicRoutes);
platformRouter.use('/yandex-card-audit', yandexCardAuditRoutes);
platformRouter.use('/website-check', websiteCheckRoutes);
platformRouter.use('/watch-feed', watchFeedRoutes);
platformRouter.use('/notice-audit', noticeAuditRoutes);
platformRouter.use('/notifications', notificationsRoutes);
platformRouter.use('/opening', openingRoutes);
platformRouter.use('/franchise-tasks', franchiseTasksRoutes);
platformRouter.use('/franchise-standards', franchiseStandardsRoutes);
platformRouter.use('/franchise-audit-public', franchiseAuditPublicRoutes);
platformRouter.use('/franchise-assistant', franchiseAssistantRoutes);
platformRouter.use('/monthly-check', monthlyCheckRoutes);
platformRouter.use('/my-points', myPointsRoutes);
platformRouter.use('/telegram-webhook', telegramWebhookRoutes);
platformRouter.use('/outside-watch', outsideWatchRoutes);
platformRouter.use('/partner', partnerRoutes);
platformRouter.use('/admin/partners', adminPartnerRoutes);
platformRouter.use('/ready-pack', readyPackRoutes);

// Переключатели вида кабинета (26.10.2026). securityPath — «Безопасность»
// как путь из 4 этапов (Узнать → Исправить → Держать → Быть готовым, план
// 26.10 шаг 2.5). SECURITY_PATH_UI=false в .env — старые вкладки, без деплоя.
// homePath — на главной одна строка «Следующий шаг» вместо всех нарушений в
// «Что сделать» (HOME_PATH_UI=false — как было). firstSteps — «Первые 3
// дела» на главной вместо слайдов при первом входе (FIRST_STEPS_UI=false —
// снова слайды).
// simpleHome (09.11.2026) — витрина ситуаций / сжатая главная вместо обычного
// кабинета. 11.11.2026: по решению владельца на главной ЛК снова обычный
// экран; витрина — только при явном SIMPLE_HOME_UI=true (остаётся /cases).
platformRouter.get('/ui-config', (req, res) => {
  res.json({
    securityPath: process.env.SECURITY_PATH_UI !== 'false',
    homePath: process.env.HOME_PATH_UI !== 'false',
    firstSteps: process.env.FIRST_STEPS_UI !== 'false',
    simpleHome: process.env.SIMPLE_HOME_UI === 'true',
  });
});

module.exports = { authRoutes, platformRouter, legalRoutes };
