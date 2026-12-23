// Вход без теста (23.12.2026): короткий опрос и общий список открыты без
// аккаунта. Регистрация нужна, чтобы сохранить ответы, оплатить и скачать.
// Общее заключение за ту же цену, что персональное. Кабинет на этом входе
// не открывается, пока человек не купит заключение/документы (месяц в подарок)
// или подписку. Закрытых разделов на экране нет — их просто не показываем.

const express = require('express');
const pool = require('../db/pool');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../core/middleware/auth');
const { requireTenant } = require('../core/middleware/tenancy');
const { requireRole } = require('../core/middleware/role');
const { isSubscriptionActive } = require('../core/middleware/subscription');
const { getAddon, priceForCompany, REPORT_BUNDLE_PRICE_RUB } = require('../core/addons');
const { accessLevel } = require('../core/freeTier');
const repository = require('../modules/security/content/repository');
const scoring = require('../modules/security/content/scoring');
const { mergeDocumentSections, mergeAttentionZones } = require('../modules/security/content/mergeSections');
const { loadProfile } = require('../modules/security/profile');
const { ensureNicheModules } = require('../modules/security/nicheModules');
const { SEGMENTS } = require('../modules/security/content/segments');

const router = express.Router();

const REPORT_PRICE_RUB = 1990;

const BLOCKS = [
  [1, 'Документы и статус'],
  [2, 'Санитария'],
  [3, 'Оборудование и материалы'],
  [4, 'Сотрудники'],
  [5, 'Данные клиентов'],
  [6, 'Помещение'],
  [7, 'Дополнительно'],
  [8, 'Особенности услуг'],
  [9, 'Банк и деньги'],
];

const BEAUTY = SEGMENTS.find((s) => s.key === 'beauty');
const BEAUTY_KEYS = new Set((BEAUTY?.niches || []).filter((n) => n.paidAudit).map((n) => n.key));

function beautyOptions() {
  return (BEAUTY?.niches || [])
    .filter((n) => n.paidAudit)
    .map((n) => ({ key: n.key, label: n.label }));
}

function publicItem(v) {
  return {
    title: v.title,
    description: v.description,
    block: v.block,
    note: v.block === 4 ? 'если есть сотрудники' : null,
  };
}

function paidItem(v) {
  return {
    ...publicItem(v),
    risk: v.risk,
    fineText: v.fineText,
    solution: v.solution,
    howTo: v.howTo || [],
    normBase: v.normBase,
  };
}

async function catalog(niches, hasEmployees) {
  const seen = new Map();
  for (const niche of niches) {
    const matrix = await repository.getViolationMatrix(niche);
    for (const v of matrix || []) {
      if (v.block === 4 && !hasEmployees) continue;
      if (!seen.has(v.title)) seen.set(v.title, v);
    }
  }
  return scoring.sortByRisk([...seen.values()]);
}

function grouped(items, open) {
  const map = new Map(BLOCKS);
  const buckets = new Map();
  for (const v of items) {
    const label = map.get(v.block) || 'Другое';
    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label).push(open ? paidItem(v) : publicItem(v));
  }
  return [...buckets.entries()].map(([title, list]) => ({ title, items: list }));
}

async function companyFlags(companyId) {
  const { rows } = await pool.query(
    'SELECT ready_pack, name FROM companies WHERE id = $1',
    [companyId]
  );
  return rows[0] || { ready_pack: false, name: null };
}

async function purchases(companyId) {
  const [{ rows: reports }, { rows: docs }] = await Promise.all([
    pool.query(
      `SELECT id, report_number, unlocked_without_subscription
       FROM security_reports WHERE company_id = $1 AND kind = 'general'
       ORDER BY generated_at DESC LIMIT 1`,
      [companyId]
    ),
    pool.query(
      `SELECT 1 FROM addon_purchases
       WHERE company_id = $1 AND addon_key = 'document_templates' AND status = 'succeeded' LIMIT 1`,
      [companyId]
    ),
  ]);
  const cabinet = (await accessLevel(companyId)) === 'full';
  const report = reports[0] || null;
  const conclusionOpen = !!(report?.unlocked_without_subscription || cabinet);
  return { report, documentsPurchased: docs.length > 0, cabinetOpen: cabinet, conclusionOpen };
}

async function ensureReport(companyId) {
  const { rows } = await pool.query(
    `SELECT id, report_number FROM security_reports
     WHERE company_id = $1 AND kind = 'general' ORDER BY generated_at DESC LIMIT 1`,
    [companyId]
  );
  if (rows[0]) return rows[0];
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const number = `GEN-${stamp}-${companyId}`;
  const inserted = await pool.query(
    `INSERT INTO security_reports (company_id, session_id, report_number, kind)
     VALUES ($1, NULL, $2, 'general')
     RETURNING id, report_number`,
    [companyId, number]
  );
  return inserted.rows[0];
}

async function prices(companyId) {
  const { rows } = await pool.query('SELECT franchise_group_id FROM companies WHERE id = $1', [companyId]);
  const docs = priceForCompany('document_templates', { inNetwork: !!rows[0]?.franchise_group_id });
  return {
    reportRub: REPORT_PRICE_RUB,
    documentsRub: docs.priceRub,
    bundleRub: REPORT_BUNDLE_PRICE_RUB,
    documentsLabel: getAddon('document_templates').label,
  };
}

function publicPrices() {
  const docs = priceForCompany('document_templates', { inNetwork: false });
  return {
    reportRub: REPORT_PRICE_RUB,
    documentsRub: docs.priceRub,
    bundleRub: REPORT_BUNDLE_PRICE_RUB,
    documentsLabel: getAddon('document_templates').label,
  };
}

function readSurvey(body) {
  const niches = [...new Set((body?.niches || []).filter((n) => BEAUTY_KEYS.has(n)))];
  const legalForm = body?.legalForm;
  const hasEmployees = !!body?.hasEmployees;
  if (niches.length === 0) return { error: 'Выберите хотя бы одну услугу' };
  if (!['self_employed', 'ip', 'ooo'].includes(legalForm)) return { error: 'Выберите оформление' };
  return { niches, legalForm, hasEmployees };
}

// Список без аккаунта: только название и описание. Штраф, норма и шаги
// сюда не попадают — они открываются после оплаты.
router.get(
  '/public',
  asyncHandler(async (req, res) => {
    res.json({ niches: beautyOptions(), prices: publicPrices() });
  })
);

router.post(
  '/public/list',
  asyncHandler(async (req, res) => {
    const survey = readSurvey(req.body);
    if (survey.error) return res.status(400).json({ error: survey.error });
    const items = await catalog(survey.niches, survey.hasEmployees);
    res.json({
      niches: beautyOptions(),
      selected: survey.niches,
      legalForm: survey.legalForm,
      hasEmployees: survey.hasEmployees,
      surveyDone: true,
      groups: grouped(items, false),
      itemCount: items.length,
      conclusionOpen: false,
      documentsPurchased: false,
      cabinetOpen: false,
      prices: publicPrices(),
    });
  })
);

router.use(requireAuth, requireTenant, requireRole('owner'));

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const companyId = req.tenant.companyId;
    const flags = await companyFlags(companyId);
    const profile = await loadProfile(companyId);
    const bought = await purchases(companyId);
    const price = await prices(companyId);
    const niches = (profile?.niches || []).filter((n) => BEAUTY_KEYS.has(n));
    const hasEmployees = profile ? profile.workModel === 'employees' || profile.workModel === 'mixed' : false;
    const items = niches.length ? await catalog(niches, hasEmployees) : [];
    let reportId = bought.report?.id || null;
    if (niches.length > 0 && profile?.legalForm && !reportId) {
      const created = await ensureReport(companyId);
      reportId = created.id;
    }
    res.json({
      readyPack: !!flags.ready_pack,
      niches: beautyOptions(),
      selected: niches,
      legalForm: profile?.legalForm || null,
      hasEmployees: profile ? profile.workModel === 'employees' || profile.workModel === 'mixed' : null,
      surveyDone: niches.length > 0 && !!profile?.legalForm,
      groups: grouped(items, bought.conclusionOpen),
      itemCount: items.length,
      conclusionOpen: bought.conclusionOpen,
      reportId,
      documentsPurchased: bought.documentsPurchased,
      cabinetOpen: bought.cabinetOpen,
      prices: price,
    });
  })
);

router.post(
  '/survey',
  asyncHandler(async (req, res) => {
    const survey = readSurvey(req.body);
    if (survey.error) return res.status(400).json({ error: survey.error });
    const { niches, legalForm, hasEmployees } = survey;
    const workModel = hasEmployees ? 'employees' : 'alone';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO security_profiles (company_id, legal_form, work_model, segment, updated_at)
         VALUES ($1, $2, $3, 'beauty', now())
         ON CONFLICT (company_id) DO UPDATE SET
           legal_form = EXCLUDED.legal_form, work_model = EXCLUDED.work_model,
           segment = 'beauty', updated_at = now()`,
        [req.tenant.companyId, legalForm, workModel]
      );
      await client.query('DELETE FROM security_profile_niches WHERE company_id = $1', [req.tenant.companyId]);
      for (const niche of niches) {
        await client.query(
          'INSERT INTO security_profile_niches (company_id, niche) VALUES ($1, $2)',
          [req.tenant.companyId, niche]
        );
      }
      await client.query(
        `UPDATE companies SET signup_niche = $2, industry_segment = 'beauty', legal_form = $3, has_employees = $4
         WHERE id = $1`,
        [req.tenant.companyId, niches[0], legalForm, hasEmployees]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    await ensureNicheModules(req.tenant.companyId, niches);
    const report = await ensureReport(req.tenant.companyId);
    res.json({ ok: true, reportId: report.id });
  })
);

// PDF общего заключения собирается в report.routes по kind = general.
async function generalReportInputs(companyId) {
  const profile = await loadProfile(companyId);
  if (!profile) return null;
  const niches = profile.niches.filter((n) => BEAUTY_KEYS.has(n));
  const hasEmployees = profile.workModel === 'employees' || profile.workModel === 'mixed';
  const items = await catalog(niches, hasEmployees);
  const sections = (await Promise.all(niches.map((n) => repository.getMandatoryDocuments(n)))).filter(Boolean);
  const zones = (await Promise.all(niches.map((n) => repository.getAttentionZones(n)))).filter(Boolean);
  zones.push(repository.getCommonAttentionZones());
  return {
    profile,
    niches,
    items,
    mandatoryDocuments: mergeDocumentSections(sections).filter((s) => !s.employerOnly || hasEmployees),
    attentionZones: mergeAttentionZones(zones).filter((z) => !z.employerOnly || hasEmployees),
  };
}

module.exports = router;
module.exports.generalReportInputs = generalReportInputs;
module.exports.REPORT_PRICE_RUB = REPORT_PRICE_RUB;
