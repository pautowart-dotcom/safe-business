const express = require('express');
const pool = require('../db/pool');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../core/middleware/auth');
const { requireTenant } = require('../core/middleware/tenancy');
const { requireRole } = require('../core/middleware/role');
const { studioOsBundleKeys } = require('../core/modules-registry');
const { isNewCohortNow, NEW_COHORT_MODULES } = require('../core/cohort');
const { logEvent } = require('../core/eventLog');
const { logAudit } = require('../core/auditLog');
const { TAX_REGIMES, syncTaxDeadlines, syncPatentDeadlines } = require('../core/taxDeadlines');
const { isSubscriptionActive } = require('../core/middleware/subscription');
const freeTier = require('../core/freeTier');

const router = express.Router();

// Юрформа компании (Фаза 0 движка бизнес-статуса, миграция 0105) — та же
// проверка значений, что в CHECK на companies.legal_form.
const LEGAL_FORMS = ['self_employed', 'ip', 'ooo'];

// Владелец может завести дополнительную компанию под тем же аккаунтом
// (например вторую студию) — не только при регистрации.
router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { name, industrySegment } = req.body;
    if (!name) {
      return res.status(400).json({ error: 'Укажите название компании' });
    }

    // requireAuth (не requireTenant) — так и должно быть: этим же роутом
    // заводит самую первую компанию человек, у которого их вообще ещё нет
    // (Super Admin при первом входе). Но раньше здесь не было вообще
    // никакой проверки роли для случая "компании уже есть" — админ или
    // мастер, оказавшись на экране "Сменить компанию" → "+ Добавить
    // студию", тоже мог бы завести отдельную новую компанию и стать её
    // владельцем, хотя по смыслу это действие только для владельца.
    const existingMemberships = await pool.query(
      `SELECT 1 FROM memberships WHERE user_id = $1 AND invite_status = 'active' AND role = 'owner' LIMIT 1`,
      [req.user.id]
    );
    const hasAnyMembership = await pool.query(
      `SELECT 1 FROM memberships WHERE user_id = $1 AND invite_status = 'active' LIMIT 1`,
      [req.user.id]
    );
    if (hasAnyMembership.rows.length > 0 && existingMemberships.rows.length === 0) {
      return res.status(403).json({ error: 'Заводить новую компанию может только владелец' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Пробный месяц — один на владельца (проверка 27.10.2026): вторая и
      // следующие компании получают тот же срок, что у самой поздней из уже
      // заведённых, иначе «новая компания» = бесконечный бесплатный доступ.
      const companyResult = await client.query(
        `INSERT INTO companies (name, industry_segment, created_by_user_id, trial_ends_at)
         VALUES ($1, $2, $3, LEAST(now() + interval '30 days',
           COALESCE((SELECT MAX(trial_ends_at) FROM companies WHERE created_by_user_id = $3 AND subscription_status = 'trial'), now() + interval '30 days')))
         RETURNING id, name`,
        [name, industrySegment || null, req.user.id]
      );
      const company = companyResult.rows[0];

      const membershipResult = await client.query(
        `INSERT INTO memberships (user_id, company_id, role, invite_status)
         VALUES ($1, $2, 'owner', 'active') RETURNING id, role, branch_id`,
        [req.user.id, company.id]
      );
      const membership = membershipResult.rows[0];

      // См. комментарий в auth.routes.js (register) — то же решение
      // владельца (31.07.2026), тот же список по умолчанию.
      //
      // 06.09.2026: этот маршрут ("+ Добавить студию" / создание компании
      // не через /auth/register) не получил апдейт от 03.09 (core/cohort.js,
      // см. auth.routes.js) вместе с ним — новая когорта заводила здесь
      // студию через этот путь и всё равно получала полный операционный
      // набор в обход решения "новым компаниям её вообще не включаем".
      // Тот же isNewCohortNow()-переключатель, что и в auth.routes.js.
      const defaultModules = isNewCohortNow() ? NEW_COHORT_MODULES : [...studioOsBundleKeys(), 'clients', 'visits'];
      for (const moduleKey of defaultModules) {
        await client.query(
          `INSERT INTO company_modules (company_id, module_key, enabled) VALUES ($1, $2, true)
           ON CONFLICT (company_id, module_key) DO NOTHING`,
          [company.id, moduleKey]
        );
      }

      await client.query('COMMIT');
      await logEvent({
        companyId: company.id,
        moduleKey: 'platform',
        userId: req.user.id,
        entityType: 'company',
        entityId: company.id,
        action: 'company.registered',
      });
      await logAudit({
        companyId: company.id,
        userId: req.user.id,
        action: 'company.registered',
        entityType: 'company',
        entityId: company.id,
      });

      res.status(201).json({
        companyId: company.id,
        companyName: company.name,
        membershipId: membership.id,
        role: membership.role,
        branchId: membership.branch_id,
      });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

router.get(
  '/current',
  requireAuth,
  requireTenant,
  asyncHandler(async (req, res) => {
    const [companyRes, nichesRes] = await Promise.all([
      pool.query(
        `SELECT id, name, industry_segment, signup_niche, subscription_status, plan_key, trial_ends_at, tax_regime,
                subscription_current_period_end, subscription_price_rub,
                ai_advisor_subscription_status, ai_advisor_subscription_current_period_end,
                ai_advisor_subscription_price_rub, free_addons,
                to_char(ip_registered_at, 'YYYY-MM-DD') AS ip_registered_at, has_employees,
                to_char(sout_last_at, 'YYYY-MM-DD') AS sout_last_at, created_at, is_test, default_daily_hours,
                legal_form, region_code, is_franchise, franchise_registered_to, opening_status, ready_pack
         FROM companies WHERE id = $1`,
        [req.tenant.companyId]
      ),
      // Ниши компании — нужны и не-владельцу (например, форме визита в
      // Visits.jsx), а весь раздел "Безопасность" (где эти ниши выбираются)
      // owner-only, поэтому список ниш отдаём здесь же, в общедоступной
      // сводке о компании, а не заводим исключение в security.routes.js.
      pool.query(`SELECT niche FROM security_profile_niches WHERE company_id = $1 ORDER BY niche`, [req.tenant.companyId]),
    ]);
    if (companyRes.rows.length === 0) {
      return res.status(404).json({ error: 'Компания не найдена' });
    }
    const company = companyRes.rows[0];
    // hasAiAccess (20.09.2026) — ИИ входит в подписку: доступ = оплаченная
    // подписка или ручной бесплатный доступ (та же формула, что в
    // requireAiAdvisorSubscription, core/middleware/subscription.js).
    const hasAiAccess = company.free_addons || (await isSubscriptionActive(req.tenant.companyId));
    // Пункт меню «Пульт сети» (16.10.2026) — та же логика доступа, что
    // networkAccess() в franchise.routes.js: владелец сети или администратор
    // его компании с выданным доступом.
    const { rows: networkRows } = await pool.query(
      `SELECT 1 FROM franchise_groups fg
       WHERE fg.owner_company_id = $1
         AND ($2 = 'owner' OR ($2 = 'admin' AND EXISTS (
           SELECT 1 FROM franchise_group_viewers v WHERE v.franchise_group_id = fg.id AND v.membership_id = $3)))`,
      [req.tenant.companyId, req.tenant.role, req.tenant.membershipId]
    );
    // accessLevel (18.10.2026, core/freeTier.js): 'full' | 'free' | 'locked' —
    // фронт показывает бесплатному уровню подсказки про подписку.
    const accessLevel = await freeTier.accessLevel(req.tenant.companyId);
    res.json({ ...company, hasAiAccess, accessLevel, hasNetworkCabinet: networkRows.length > 0, niches: nichesRes.rows.map((r) => r.niche) });
  })
);

router.get('/tax-regimes', requireAuth, (req, res) => res.json(TAX_REGIMES));

// Справочник регионов (Фаза 0, миграция 0105) — сид всех 89 субъектов РФ,
// для выпадающего списка при выборе региона компании (нужен движку
// регионального патента, Фаза 2). Сортировка по названию — по коду читать
// неудобно, это не таблица кодов, а список для человека.
router.get(
  '/regions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query('SELECT region_code AS code, name FROM regions ORDER BY name');
    res.json(rows);
  })
);

router.patch(
  '/current',
  requireAuth,
  requireTenant,
  requireRole('owner', 'admin'),
  asyncHandler(async (req, res) => {
    const { name, industrySegment, taxRegime, ipRegisteredAt, hasEmployees, defaultDailyHours, legalForm, regionCode } = req.body;
    // taxRegime может прийти '' (сброс режима на "не указан" из фронта) —
    // это валидный случай, отличный от неизвестного ключа. legalForm/
    // regionCode — та же логика (Фаза 0/1 движка бизнес-статуса).
    if (taxRegime && !TAX_REGIMES.some((r) => r.key === taxRegime)) {
      return res.status(400).json({ error: 'Неизвестный налоговый режим' });
    }
    if (legalForm && !LEGAL_FORMS.includes(legalForm)) {
      return res.status(400).json({ error: 'Неизвестная форма бизнеса' });
    }
    if (defaultDailyHours !== undefined && defaultDailyHours !== null && defaultDailyHours !== '' && Number(defaultDailyHours) <= 0) {
      return res.status(400).json({ error: 'Рабочих часов в день должно быть больше нуля' });
    }
    if (regionCode) {
      const { rows: regionRows } = await pool.query('SELECT 1 FROM regions WHERE region_code = $1', [regionCode]);
      if (regionRows.length === 0) {
        return res.status(400).json({ error: 'Неизвестный код региона' });
      }
    }

    const { rows } = await pool.query(
      `UPDATE companies SET
         name = COALESCE($1, name),
         industry_segment = COALESCE($2, industry_segment),
         tax_regime = CASE WHEN $3 THEN $4 ELSE tax_regime END,
         ip_registered_at = CASE WHEN $5 THEN $6 ELSE ip_registered_at END,
         has_employees = CASE WHEN $7 THEN $8 ELSE has_employees END,
         default_daily_hours = COALESCE($10, default_daily_hours),
         legal_form = CASE WHEN $11 THEN $12 ELSE legal_form END,
         region_code = CASE WHEN $13 THEN $14 ELSE region_code END
       WHERE id = $9
       RETURNING id, name, industry_segment, subscription_status, trial_ends_at, tax_regime,
                 to_char(ip_registered_at, 'YYYY-MM-DD') AS ip_registered_at, has_employees,
                 to_char(sout_last_at, 'YYYY-MM-DD') AS sout_last_at, created_at, default_daily_hours,
                 legal_form, region_code`,
      [
        name || null, industrySegment || null,
        taxRegime !== undefined, taxRegime || null,
        ipRegisteredAt !== undefined, ipRegisteredAt || null,
        hasEmployees !== undefined, hasEmployees === undefined ? null : !!hasEmployees,
        req.tenant.companyId,
        defaultDailyHours || null,
        legalForm !== undefined, legalForm || null,
        regionCode !== undefined, regionCode || null,
      ]
    );

    // Пакет 4, Этап 2: любое из трёх исходных данных для налоговых
    // напоминаний (режим/дата регистрации/сотрудники) может измениться
    // независимо — пересчитываем слоты по актуальному состоянию компании
    // целиком, а не только по тому полю, что пришло в этом запросе.
    if (taxRegime !== undefined || ipRegisteredAt !== undefined || hasEmployees !== undefined) {
      await syncTaxDeadlines(req.tenant.companyId, rows[0].tax_regime, {
        ipRegisteredAt: rows[0].ip_registered_at,
        hasEmployees: rows[0].has_employees,
      });
      await syncPatentDeadlines(req.tenant.companyId);
    }

    res.json(rows[0]);
  })
);

module.exports = router;
