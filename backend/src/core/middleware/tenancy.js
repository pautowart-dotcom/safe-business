const pool = require('../../db/pool');
const asyncHandler = require('../../utils/asyncHandler');
const freeTier = require('../freeTier');

// С 27.07.2026 бесплатного пользования после триала больше нет — компания,
// зарегистрированная ПОСЛЕ этой даты, теряет доступ к платформе, если триал
// истёк, а оплаты не было. Компании старше этой даты (в т.ч. текущие
// тестовые) намеренно не трогаем — таково было решение владельца, чтобы не
// сломать то, чем уже пользуются, без отдельного разговора о каждой из них.
const HARD_TRIAL_CUTOFF = new Date('2026-07-27T00:00:00Z');

// Пути, которые обязаны оставаться доступны даже закрытой компании — иначе
// не из чего будет оформить подписку и не откуда узнать её статус.
//
// 29.08.2026 — найдено и исправлено реальное расхождение: FAQ
// (миграция 0039/0047) и текст страницы подписки (frontend/src/pages/
// Subscription.jsx) прямо обещают «тест безопасности, его результат и
// индекс остаются бесплатными независимо от подписки», но этот блок до сих
// пор закрывал ВЕСЬ модуль security плоским 402 — включая сам тест. Ниже
// освобождены только пути, которые реально обещаны бесплатными (профиль
// сегментации, статус, сессии теста, отчёты/просмотр результата — сама
// выгрузка PDF остаётся платной через собственную проверку внутри
// report.routes.js, эта проверка не зависит от requireTenant и продолжает
// работать). НЕ освобождены: /documents, /violations, /document-risk-checks
// и другие — это платное текущее ведение комплаенса, а не разовая
// диагностика, FAQ их бесплатными не называет.
const EXEMPT_PATH_PREFIXES = [
  '/api/platform/companies/current',
  '/api/platform/subscription',
  '/api/modules/security/profile',
  '/api/modules/security/status',
  '/api/modules/security/sessions',
  '/api/modules/security/reports',
];

function isExempt(req) {
  return EXEMPT_PATH_PREFIXES.some((p) => req.originalUrl.startsWith(p));
}

// Вход без теста (23.12.2026): кабинет закрыт, но список, оплата, купленное
// заключение и документы должны открываться. Остальные разделы не отдаём.
const READY_PACK_PREFIXES = [
  '/api/platform/companies/current',
  '/api/platform/subscription',
  '/api/platform/addons',
  '/api/platform/modules',
  '/api/platform/ready-pack',
  '/api/platform/support',
  '/api/modules/document-templates',
  '/api/modules/security/reports',
  '/api/modules/security/instructions',
];

function isReadyPackPath(req) {
  return READY_PACK_PREFIXES.some((p) => req.originalUrl.startsWith(p));
}

// Требует, чтобы requireAuth уже отработал и заполнил req.authSession.
const requireTenant = asyncHandler(async (req, res, next) => {
  if (!req.authSession || req.authSession.session !== 'company') {
    return res.status(401).json({ error: 'Выберите компанию для продолжения' });
  }

  // Аудит безопасности 29.07.2026: компани-токен живёт до 30 дней
  // (core/jwt.js) и раньше req.tenant заполнялся целиком из его подписи —
  // уволенный сотрудник (удалённое членство) или смена роли владельцем
  // продолжали действовать до истечения токена, а не сразу. Теперь
  // членство и роль перепроверяются по факту на каждый запрос.
  // С 0060_membership_deactivation.sql увольнение — это active=false, а не
  // DELETE (визиты уволенного мастера нельзя терять — ON DELETE RESTRICT в
  // 0003_visits.sql), так что active тоже обязателен в этом условии, иначе
  // уволенный сохранит доступ до истечения токена, как и было до фикса выше.
  const membershipRes = await pool.query(
    `SELECT role, branch_id FROM memberships
     WHERE id = $1 AND company_id = $2 AND user_id = $3 AND invite_status = 'active' AND active = true`,
    [req.authSession.membershipId, req.authSession.companyId, req.authSession.sub]
  );
  if (membershipRes.rows.length === 0) {
    return res.status(401).json({ error: 'Доступ к этой компании больше недоступен — войдите заново' });
  }

  req.tenant = {
    companyId: req.authSession.companyId,
    membershipId: req.authSession.membershipId,
    role: membershipRes.rows[0].role,
    branchId: membershipRes.rows[0].branch_id || null,
  };

  // Последняя активность компании — для пульта сети («давно не заходили»,
  // 16.10.2026). Пишем не чаще раза в час и не ждём ответа: запрос клиента
  // от этого не должен замедляться или падать.
  pool
    .query(
      `UPDATE companies SET last_active_at = now()
       WHERE id = $1 AND (last_active_at IS NULL OR last_active_at < now() - interval '1 hour')`,
      [req.tenant.companyId]
    )
    .catch(() => {});

  if (!isExempt(req)) {
    // 24.11.2026: бесплатного кабинета после пробного месяца нет.
    // Открыто, пока идёт пробный период, подписка или подарочный доступ.
    const level = await freeTier.accessLevel(req.tenant.companyId);
    req.accessLevel = level;
    if (level === 'locked' || level === 'ready') {
      const { rows: packRows } = await pool.query(
        'SELECT ready_pack FROM companies WHERE id = $1',
        [req.tenant.companyId]
      );
      if (packRows[0]?.ready_pack && isReadyPackPath(req)) {
        req.accessLevel = 'ready';
        return next();
      }
      return res.status(402).json({
        error: 'Пробный период закончился. Оформите подписку, чтобы продолжить.',
        requiresSubscription: true,
      });
    }
  }

  next();
});

module.exports = { requireTenant, HARD_TRIAL_CUTOFF };
