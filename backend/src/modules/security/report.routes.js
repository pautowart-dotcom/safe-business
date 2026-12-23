const express = require('express');
const pool = require('../../db/pool');
const asyncHandler = require('../../utils/asyncHandler');
const { requireRole } = require('../../core/middleware/role');
const { requirePaidPlan, isSubscriptionActive } = require('../../core/middleware/subscription');
const { requireTestCompany } = require('../../core/middleware/testCompany');
const { logEvent } = require('../../core/eventLog');
const repository = require('./content/repository');
const { mergeDocumentSections, mergeAttentionZones } = require('./content/mergeSections');
const { loadProfile } = require('./profile');
const { computeSecurityStatus } = require('./status');
const { buildReport, LEGAL_FORM_LABELS } = require('./report/build');
const { renderPdf } = require('./report/pdf');
const { generalReportInputs } = require('../../platform/ready-pack.routes');
const { buildRoadmap, NICHE_LABELS } = require('../roadmap/content/buildRoadmap');
const { renderRoadmapPdf } = require('../../platform/roadmapPdf');

const router = express.Router();

// См. security.routes.js — тот же owner-only гейт на весь модуль
// (политика конфиденциальности §8.4). requirePaidPlan ниже — независимая
// ось (подписка на платформу), не заменяет ролевую проверку.
router.use(requireRole('owner'));

// Отчёт всегда собирается по ТЕКУЩЕМУ состоянию (актуальные ниши профиля,
// последняя завершённая сессия каждой) — не только по нише той сессии,
// которую только что завершили. Если владелец, например, вчера добавил
// нишу и прошёл только её тест сегодня, а маникюр проходил месяц назад,
// отчёт всё равно объединяет обе — computeSecurityStatus.js уже считает
// именно так.
async function loadReportInputs(companyId, profile) {
  const status = await computeSecurityStatus(companyId);

  const sectionsPerNiche = await Promise.all(status.testedNiches.map((n) => repository.getMandatoryDocuments(n)));
  const zonesPerNiche = await Promise.all(status.testedNiches.map((n) => repository.getAttentionZones(n)));
  // commonAttentionZones — не привязаны к нише (см. content/pdf/attention-zones/common.js),
  // добавляются в тот же merge, что и нишевые зоны, независимо от того,
  // какие ниши тестировала компания.
  zonesPerNiche.push(repository.getCommonAttentionZones());

  return {
    status,
    mandatoryDocuments: mergeDocumentSections(sectionsPerNiche.filter(Boolean)),
    attentionZones: mergeAttentionZones(zonesPerNiche.filter(Boolean)),
  };
}

// Вынесено в функцию (19.08.2026) — нужна не только обработчику скачивания
// ниже, но и вебхуку разовой оплаты анонимного аудита (subscription.routes.js),
// который отправляет PDF вложением на почту гостя вместо отдачи по HTTP.
async function buildGeneralReportPdfBuffer(companyId, reportRow) {
  const inputs = await generalReportInputs(companyId);
  if (!inputs) {
    const err = new Error('Сначала ответьте на короткий опрос');
    err.status = 409;
    throw err;
  }
  const { rows: companyRows } = await pool.query('SELECT name FROM companies WHERE id = $1', [companyId]);
  const nicheLabels = [];
  for (const niche of inputs.niches) {
    const nicheContent = await repository.getNiche(inputs.profile.segment || 'beauty', niche);
    nicheLabels.push(nicheContent ? nicheContent.label : niche);
  }
  const companyName = companyRows[0]?.name || null;
  return renderPdf({
    general: true,
    titlePage: {
      niche: nicheLabels.length > 0 ? nicheLabels.join(' + ') : '—',
      legalForm: LEGAL_FORM_LABELS[inputs.profile.legalForm],
      generatedAt: new Date(),
      reportNumber: reportRow.report_number,
      companyName: companyName && companyName !== 'Моя компания' ? companyName : null,
    },
    items: inputs.items,
    mandatoryDocuments: inputs.mandatoryDocuments,
    attentionZones: inputs.attentionZones,
    authorities: [
      { name: 'Роспотребнадзор', checks: 'Санитарные нормы, защиту прав потребителей, персональные данные клиентов.', requests: 'Журналы стерилизации/уборки, ППК, сертификаты на материалы, согласия клиентов.' },
      { name: 'Роскомнадзор', checks: 'Обработку персональных данных.', requests: 'Уведомление оператора ПД, политику конфиденциальности, согласия на обработку ПД.' },
      { name: 'Государственная инспекция труда', checks: 'Оформление сотрудников и охрану труда.', requests: 'Трудовые договоры, СОУТ, журналы инструктажа, медкнижки сотрудников.' },
      { name: 'МЧС', checks: 'Пожарную безопасность помещения.', requests: 'План эвакуации, акты проверки огнетушителей, документы на пожарную сигнализацию.' },
      { name: 'ФНС', checks: 'Кассовую и налоговую дисциплину.', requests: 'Чеки, документы по расчётам с клиентами и подрядчиками.' },
    ],
    disclaimer:
      'Настоящий документ носит исключительно информационный характер и не является юридической консультацией либо официальным заключением. ' +
      'Это общий перечень требований для выбранной ниши и оформления, а не проверка конкретной точки. ' +
      'Перечень не является исчерпывающим для каждой конкретной ситуации, региона или формы собственности. ' +
      'Оценка штрафов носит ориентировочный характер. ' +
      'Сервис «Безопасный Бизнес» не несёт ответственности за решения, принятые на основании данного документа.',
  });
}

async function buildReportPdfBuffer(companyId, reportRow) {
  if (reportRow.kind === 'general') return buildGeneralReportPdfBuffer(companyId, reportRow);
  const profile = await loadProfile(companyId);
  const { status, mandatoryDocuments, attentionZones } = await loadReportInputs(companyId, profile);
  // «Подготовлено для: …» на обложке; гостевое «Моя компания» build.js не печатает.
  const { rows: companyRows } = await pool.query('SELECT name FROM companies WHERE id = $1', [companyId]);

  const report = await buildReport({
    niches: status.testedNiches,
    profile,
    score: status.answersWithBlocks.reduce((sum, a) => sum + a.points, 0),
    maxScore: status.answersWithBlocks.length,
    indexPercent: status.indexPercent,
    zone: status.zone,
    violations: status.violations,
    answersWithBlocks: status.answersWithBlocks,
    mandatoryDocuments,
    attentionZones,
    reportNumber: reportRow.report_number,
    companyName: companyRows[0]?.name || null,
  });

  return renderPdf(report);
}

router.post(
  '/sessions/:id/report',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM security_sessions WHERE id = $1 AND company_id = $2', [
      req.params.id,
      req.tenant.companyId,
    ]);
    const session = rows[0];
    if (!session) return res.status(404).json({ error: 'Сессия не найдена' });
    if (session.type !== 'paid' || session.status !== 'completed') {
      return res.status(400).json({ error: 'Отчёт формируется только для завершённого аудита' });
    }

    // Идемпотентно: у сессии не может быть больше одного отчёта (UNIQUE
    // session_id, миграция 0011). Содержимое отчёта детерминировано
    // (session+violations), поэтому при повторном вызове просто отдаём уже
    // существующую запись — без этого второй клик на "Скачать PDF" падал
    // с duplicate key на report_number.
    const existing = await pool.query(
      'SELECT id, report_number, generated_at FROM security_reports WHERE session_id = $1',
      [session.id]
    );
    if (existing.rows.length > 0) {
      const report = existing.rows[0];
      return res.status(200).json({
        id: report.id,
        reportNumber: report.report_number,
        generatedAt: report.generated_at,
        downloadUrl: `/api/modules/security/reports/${report.id}/download`,
      });
    }

    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const reportNumber = `AUD-${dateStamp}-${session.id}`;

    const { rows: reportRows } = await pool.query(
      `INSERT INTO security_reports (company_id, session_id, report_number)
       VALUES ($1, $2, $3) RETURNING id, report_number, generated_at`,
      [req.tenant.companyId, session.id, reportNumber]
    );

    await logEvent({
      companyId: req.tenant.companyId,
      moduleKey: 'security',
      userId: req.user.id,
      entityType: 'security_report',
      entityId: reportRows[0].id,
      action: 'security_report.generated',
    });

    res.status(201).json({
      id: reportRows[0].id,
      reportNumber: reportRows[0].report_number,
      generatedAt: reportRows[0].generated_at,
      downloadUrl: `/api/modules/security/reports/${reportRows[0].id}/download`,
    });
  })
);

router.get(
  '/reports',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, session_id, report_number, generated_at FROM security_reports WHERE company_id = $1 ORDER BY generated_at DESC`,
      [req.tenant.companyId]
    );
    res.json(rows);
  })
);

// PDF не хранится на диске — пересобирается из текущего состояния по
// требованию (данные детерминированы на момент скачивания — если владелец
// с тех пор устранил нарушение или прошёл ещё одну нишу, PDF это учтёт,
// хотя report_number/сама запись отчёта остаются привязаны к той сессии,
// после которой их впервые запросили — см. POST /sessions/:id/report).
//
// Сам тест и результат (индекс, зона, карта нарушений) бесплатны всем —
// paywall стоит только на этом роуте (скачивание файла), не на генерации
// записи отчёта (POST /sessions/:id/report) и не на /sessions/:id/result.
//
// НЕ requirePaidPlan-middleware напрямую (19.08.2026) — нужно ЕЩЁ одно
// условие прохода в дополнение к настоящей подписке: reportRow.
// unlocked_without_subscription (разовая покупка именно ЭТОГО отчёта, см.
// POST /platform/subscription/checkout-one-time и миграцию 0091) — middleware
// срабатывало бы ДО того, как мы знаем id отчёта из URL, поэтому проверка
// перенесена внутрь обработчика, после загрузки строки отчёта.
router.get(
  '/reports/:id/download',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM security_reports WHERE id = $1 AND company_id = $2', [
      req.params.id,
      req.tenant.companyId,
    ]);
    const reportRow = rows[0];
    if (!reportRow) return res.status(404).json({ error: 'Отчёт не найден' });

    if (!reportRow.unlocked_without_subscription && !(await isSubscriptionActive(req.tenant.companyId))) {
      return res.status(402).json({
        error: 'Скачивание PDF доступно после оплаты подписки на платформу',
        requiresSubscription: true,
      });
    }

    let pdfBuffer;
    try {
      pdfBuffer = await buildReportPdfBuffer(req.tenant.companyId, reportRow);
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    }
    // Факт и время скачивания (21.08.2026) — для решений по возвратам
    // (оферта §3.4(в): скачанный PDF = услуга за период оказана), видно в
    // /office/companies/:id. first_downloaded_at ставится только один раз
    // (COALESCE), download_count растёт на каждое скачивание.
    await pool.query(
      `UPDATE security_reports SET first_downloaded_at = COALESCE(first_downloaded_at, now()), download_count = download_count + 1 WHERE id = $1`,
      [reportRow.id]
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${reportRow.report_number}.pdf"`);
    res.send(pdfBuffer);
  })
);

// "Открытие ещё одной точки" — 10.08.2026: раздел "Филиалы" в продукте убран
// (каждая новая точка — отдельная компания/подписка, см. Layout.jsx), поэтому
// это НЕ сущность и не новый раздел меню, а бесстейтовая генерация: берём уже
// известные ниши/юрформу/модель работы ИЗ ПРОФИЛЯ ТЕКУЩЕЙ компании (тот же
// loadProfile, что и выше) и строим тот же движок roadmap открытия
// (modules/roadmap/content/buildRoadmap.js — общий с публичным продуктом
// "Roadmap открытия бизнеса" для новичков, backend/src/platform/roadmap.routes.js),
// но БЕЗ шага регистрации юрлица (includeRegistration: false) — юрлицо уже
// есть, вопрос не про "как зарегистрироваться", а "что оформить на новом
// адресе". Ничего не сохраняется в БД — ничего не мешает пересчитать это
// снова с другими параметрами (?niche=...), нет риска рассинхронизации с
// текущим состоянием профиля.
function pickSupportedNiches(profile) {
  return profile.niches.filter((n) => NICHE_LABELS[n]);
}

// requireTestCompany — общий middleware (core/middleware/testCompany.js):
// is_test=true у компании (миграция 0067, PATCH /admin/companies/:id/test-flag)
// — иначе прямой вызов API в обход UI всё равно сработал бы у любой компании.

function buildCompanyOpeningRoadmap(profile, requestedNiche) {
  const supported = pickSupportedNiches(profile);
  const niche = requestedNiche && supported.includes(requestedNiche) ? requestedNiche : supported.length === 1 ? supported[0] : null;
  if (!niche) return null;
  // work_model: 'alone'|'employees'|'sublet'|'mixed' (Security.jsx, WORK_MODEL_OPTIONS)
  // — то же поле, что и остальной модуль безопасности уже использует для
  // employerOnly-гейтинга, отдельного вопроса не заводим.
  const hasEmployees = profile.workModel === 'employees' || profile.workModel === 'mixed';
  return buildRoadmap({ niche, legalForm: profile.legalForm, hasEmployees, includeRegistration: false });
}

router.get(
  '/opening-roadmap',
  requireTestCompany,
  asyncHandler(async (req, res) => {
    const profile = await loadProfile(req.tenant.companyId);
    if (!profile || !profile.legalForm) {
      return res.status(409).json({ error: 'Сначала пройдите сегментацию (ниша и форма работы)' });
    }
    const supported = pickSupportedNiches(profile);
    if (supported.length === 0) {
      return res.status(409).json({ error: 'Чек-лист открытия новой точки пока доступен только для ниш красоты' });
    }
    if (supported.length > 1 && !req.query.niche) {
      return res.json({ needNicheChoice: true, niches: supported.map((n) => ({ key: n, label: NICHE_LABELS[n] })) });
    }
    const roadmap = buildCompanyOpeningRoadmap(profile, req.query.niche);
    if (!roadmap) return res.status(400).json({ error: 'Укажите нишу' });
    res.json(roadmap);
  })
);

router.get(
  '/opening-roadmap/pdf',
  requireTestCompany,
  requirePaidPlan,
  asyncHandler(async (req, res) => {
    const profile = await loadProfile(req.tenant.companyId);
    if (!profile || !profile.legalForm) {
      return res.status(409).json({ error: 'Сначала пройдите сегментацию' });
    }
    const roadmap = buildCompanyOpeningRoadmap(profile, req.query.niche);
    if (!roadmap) return res.status(400).json({ error: 'Укажите нишу' });

    const pdfBuffer = await renderRoadmapPdf({
      nicheLabel: roadmap.nicheLabel,
      legalFormLabel: roadmap.legalFormLabel,
      generatedAt: new Date(),
      stages: roadmap.stages,
      disclaimer: roadmap.disclaimer,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="roadmap-novoy-tochki.pdf"');
    res.send(pdfBuffer);
  })
);

module.exports = router;
module.exports.buildReportPdfBuffer = buildReportPdfBuffer;
