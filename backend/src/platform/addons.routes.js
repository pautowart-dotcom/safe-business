const express = require('express');
const pool = require('../db/pool');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../core/middleware/auth');
const { requireTenant } = require('../core/middleware/tenancy');
const { requireRole } = require('../core/middleware/role');
const { createPayment } = require('../core/yookassa');
const { ADDON_CATALOG, getAddon, priceForCompany, REPORT_BUNDLE_PRICE_RUB } = require('../core/addons');
const { evaluatePromo, evaluateBundlePromo } = require('../core/promoCodes');
const { findPartnerByCode, partnerOfferForCheckout, partnerSplit } = require('../core/partnerProgram');
// Цена заключения — та же, что в subscription.routes.js (SUBSCRIPTION_PRICE_RUB).
const REPORT_PRICE_RUB = 1990;
const { sendPushToSuperAdmins } = require('../core/pushNotify');
const { checkClaimAllowed, recordClaim } = require('../core/loginRateLimit');

const router = express.Router();

router.use(requireAuth, requireTenant);

async function isNetworkPoint(companyId) {
  const { rows } = await pool.query('SELECT franchise_group_id FROM companies WHERE id = $1', [companyId]);
  return !!rows[0]?.franchise_group_id;
}

// Весь каталог (цена/название берутся из core/addons.js — единственного
// места с ценой) + отметка, что уже куплено этой компанией. Фронт не
// хардкодит цену, только показывает то, что отдал сервер.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT addon_key FROM addon_purchases WHERE company_id = $1 AND status = 'succeeded'`,
      [req.tenant.companyId]
    );
    const purchased = new Set(rows.map((r) => r.addon_key));
    const inNetwork = await isNetworkPoint(req.tenant.companyId);
    res.json(
      Object.entries(ADDON_CATALOG)
        .filter(([, addon]) => addon.forSale !== false)
        .map(([key, addon]) => {
          const price = priceForCompany(key, { inNetwork });
          return {
            addonKey: key,
            label: addon.label,
            priceRub: price.priceRub,
            fullPriceRub: addon.priceRub,
            networkDiscountPercent: price.networkDiscountPercent,
            // Цена для точки сети — пульт показывает её владельцу сети.
            networkPriceRub: priceForCompany(key, { inNetwork: true }).priceRub,
            // Набор с заключением (экран результата теста, 24.10.2026).
            ...(key === 'document_templates' ? { bundleWithReportPriceRub: REPORT_BUNDLE_PRICE_RUB } : {}),
            purchased: purchased.has(key),
          };
        })
    );
  })
);

// Разовый платёж (savePaymentMethod не передаём — в отличие от базовой
// подписки здесь нет автосписаний, повторной оплаты этого addon_key для
// той же компании не будет). Отдельный чек-аут всегда, даже если у
// компании уже есть сохранённая карта от базовой подписки — владелец
// решил (12.08.2026) не объединять два разных платежа автоматически.
//
// requireTestCompany, который здесь был (фикс 12.08.2026 — без него
// любая компания могла заплатить за функцию, которая всё равно оставалась
// недоступной), снят 13.08.2026 вместе с тестовым гейтом на самом модуле
// document-templates — раз функция открыта всем, чек-аут ведёт к реально
// доступной покупке, отдельная проверка больше не нужна.
router.post(
  '/:addonKey/checkout',
  requireRole('owner', 'admin'),
  asyncHandler(async (req, res) => {
    const addon = getAddon(req.params.addonKey);
    if (!addon) return res.status(400).json({ error: 'Неизвестная надстройка' });
    if (addon.forSale === false) {
      return res.status(410).json({ error: 'Отдельно больше не продаётся — входит в подписку' });
    }

    // Набор «заключение + документы» (24.10.2026): покупка документов с
    // привязанным отчётом. Отчёт должен быть этой компании и ещё не оплачен —
    // иначе человек заплатил бы за заключение второй раз.
    const bundleReportId = req.params.addonKey === 'document_templates' && req.body?.withReportId
      ? Number(req.body.withReportId)
      : null;
    if (bundleReportId !== null) {
      const { rows: reportRows } = await pool.query(
        'SELECT unlocked_without_subscription FROM security_reports WHERE id = $1 AND company_id = $2',
        [bundleReportId, req.tenant.companyId]
      );
      if (reportRows.length === 0) return res.status(404).json({ error: 'Отчёт не найден' });
      if (reportRows[0].unlocked_without_subscription) {
        return res.status(409).json({ error: 'Заключение уже оплачено — документы можно взять отдельно' });
      }
    }

    // Всё, что сейчас в продаже, покупается один раз навсегда. (Повторяемая
    // разовая проверка сайта снята с продажи 24.10.2026 — см. core/addons.js.)
    const already = await pool.query(
      `SELECT 1 FROM addon_purchases WHERE company_id = $1 AND addon_key = $2 AND status = 'succeeded' LIMIT 1`,
      [req.tenant.companyId, req.params.addonKey]
    );
    if (already.rows.length > 0) {
      return res.status(409).json({ error: 'Уже оплачено' });
    }

    // Гость анонимного теста (is_guest, см. anonymous-audit.routes.js) не
    // может попасть на /security — она за PrivateRoute, а войти ему нечем
    // (нет пароля, email — плейсхолдер guest-*@guest.business-safe.internal).
    // Тот же приём, что и в subscription.routes.js (checkout-one-time):
    // возвращаем на публичную /audit, а email/согласие на оферту берём из
    // тела запроса и сохраняем ДО оплаты — иначе чек ЮKassa и письмо с
    // результатом ушли бы на несуществующий плейсхолдер-адрес.
    const { rows: userRows } = await pool.query('SELECT is_guest, email FROM users WHERE id = $1', [req.user.id]);
    const isGuest = !!userRows[0]?.is_guest;
    let receiptEmail = req.user.email;
    // returnTo=s1_episode — витрина закрытия ситуаций (10.11.2026), без подписки.
    const returnUrl = isGuest
      ? `${process.env.FRONTEND_URL}/audit?payment=done`
      : req.body?.returnTo === 'ready_pack'
        ? `${process.env.FRONTEND_URL}/gotovoe?payment=done`
        : req.body?.returnTo === 's1_episode'
          ? `${process.env.FRONTEND_URL}/cases?b=s1&phase=episode&addonPayment=done`
          : `${process.env.FRONTEND_URL}/security?addonPayment=done`;

    if (isGuest) {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Укажите email, на который прислать результат' });
      }
      if (!req.body?.acceptedTerms) {
        return res.status(400).json({ error: 'Нужно принять условия оферты и политики конфиденциальности' });
      }
      // Как у /claim и checkout-one-time: 409 «email уже есть» без лимита =
      // перебор клиентских адресов через гостевой токен.
      if (!(await checkClaimAllowed(req.user.id))) {
        return res.status(429).json({ error: 'Слишком много попыток. Попробуйте через 15 минут' });
      }
      await recordClaim(req.user.id);
      const existing = await pool.query('SELECT 1 FROM users WHERE lower(email) = $1 AND id != $2', [email, req.user.id]);
      if (existing.rows.length > 0) {
        return res.status(409).json({
          error: 'Этот email уже зарегистрирован на платформе — войдите в аккаунт, чтобы купить там',
        });
      }
      await pool.query(
        'UPDATE users SET email = $2, accepted_terms_at = now(), analytics_consent = $3 WHERE id = $1',
        [req.user.id, email, !!req.body?.analyticsConsent]
      );
      receiptEmail = email;
    }

    const { rows } = await pool.query('SELECT name FROM companies WHERE id = $1', [req.tenant.companyId]);
    const company = rows[0];

    const metadata = { companyId: String(req.tenant.companyId), addonKey: req.params.addonKey };
    if (bundleReportId) metadata.reportId = String(bundleReportId);

    // Цена с учётом скидки точке сети (core/addons.js, 21.10.2026).
    const basePriceRub = priceForCompany(req.params.addonKey, { inNetwork: await isNetworkPoint(req.tenant.companyId) }).priceRub;

    // Промокод на документы (20.10.2026, миграция 0148): «уже оплачено» выше
    // гарантирует, что это первая покупка. Считается от цены точки сети.
    // Набор (24.10.2026): код на отчёт или на документы, см. evaluateBundlePromo.
    let promoResult = null;
    let partnerCode = req.params.addonKey === 'document_templates' ? req.body?.partnerCode : null;
    if (req.params.addonKey === 'document_templates' && req.body?.promoCode) {
      try {
        promoResult = bundleReportId
          ? await evaluateBundlePromo({
            code: req.body.promoCode, companyId: req.tenant.companyId,
            reportPriceRub: REPORT_PRICE_RUB, docsPriceRub: basePriceRub, bundlePriceRub: REPORT_BUNDLE_PRICE_RUB,
          })
          : await evaluatePromo({ code: req.body.promoCode, companyId: req.tenant.companyId, appliesTo: 'templates', priceRub: basePriceRub });
      } catch (err) {
        if (err.status && await findPartnerByCode(req.body.promoCode)) partnerCode = req.body.promoCode;
        else return res.status(err.status || 400).json({ error: err.message });
      }
    }
    const partnerOffer = req.params.addonKey === 'document_templates'
      ? await partnerOfferForCheckout({ code: partnerCode, userId: req.user.id, email: receiptEmail })
      : null;
    const split = partnerOffer
      ? partnerSplit(
        bundleReportId ? REPORT_BUNDLE_PRICE_RUB : basePriceRub,
        promoResult ? 0 : partnerOffer.discountPercent,
        promoResult ? promoResult.finalRub : null,
      )
      : null;
    const amountRub = split ? split.payRub : promoResult ? promoResult.finalRub : bundleReportId ? REPORT_BUNDLE_PRICE_RUB : basePriceRub;

    const payment = await createPayment({
      amountRub,
      description: bundleReportId ? `Заключение и ${addon.label.toLowerCase()} — ${company.name}` : `${addon.label} — ${company.name}`,
      returnUrl,
      savePaymentMethod: false,
      metadata,
      receiptEmail,
    });

    const partnerProfileId = partnerOffer?.id || null;
    await pool.query(
      `INSERT INTO addon_purchases (company_id, addon_key, yookassa_payment_id, amount_rub, status, promo_code_id, discount_rub, report_id, partner_profile_id, partner_share_rub)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9)`,
      [
        req.tenant.companyId, req.params.addonKey, payment.id, amountRub,
        promoResult?.promo.id || null,
        promoResult ? promoResult.discountRub : split ? (bundleReportId ? REPORT_BUNDLE_PRICE_RUB : basePriceRub) - split.payRub : 0,
        bundleReportId, partnerProfileId, split ? split.shareRub : null,
      ]
    );

    res.json({ confirmationUrl: payment.confirmation.confirmation_url });
  })
);

// Вебхук ЮKassa на addon-платежи обрабатывается ВНУТРИ существующего
// POST /platform/subscription/webhook (см. комментарий там) — ЮKassa шлёт
// уведомления на один-единственный URL, указанный в личном кабинете
// магазина, вне зависимости от того, какой именно товар оплачивался.
// Заводить второй webhook-роут здесь означало бы просить владельца
// вручную прописывать второй URL в настройках ЮKassa — не нужно.

// Push владельцу платформы о новой addon-оплате — вызывается из webhook
// в subscription.routes.js, вынесено сюда как отдельная функция, чтобы
// не плодить SQL-запросы к addon_purchases в чужом файле.
async function notifyAddonPurchase({ companyId, addonKey, amountRub, withReport = false }) {
  const addon = getAddon(addonKey);
  const { rows } = await pool.query('SELECT name FROM companies WHERE id = $1', [companyId]);
  const label = `${withReport ? 'Заключение + ' : ''}${addon?.label || addonKey}`;
  await sendPushToSuperAdmins({
    title: 'Оплата надстройки',
    // amountRub — реально оплаченная сумма (промокод, скидка точке сети).
    body: `${rows[0]?.name || 'Компания'} — ${label}, ${amountRub ?? addon?.priceRub ?? '?'} ₽`,
    url: '/office/companies',
  }).catch((err) => console.error('sendPushToSuperAdmins (addon) failed:', err));
}

module.exports = router;
module.exports.notifyAddonPurchase = notifyAddonPurchase;
