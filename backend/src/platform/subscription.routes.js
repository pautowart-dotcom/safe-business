const express = require('express');
const pool = require('../db/pool');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../core/middleware/auth');
const { requireTenant } = require('../core/middleware/tenancy');
const { requireRole } = require('../core/middleware/role');
const { createPayment, getPayment } = require('../core/yookassa');
const { sendPushToSuperAdmins } = require('../core/pushNotify');
const { notifyAddonPurchase } = require('./addons.routes');
const { handleAiAdvisorSubscriptionWebhook } = require('./ai-advisor-subscription.routes');
const { fulfillGuestReport, fulfillGuestDocuments } = require('./anonymous-audit.routes');
const { runScanForPurchase } = require('./website-check.routes');
const { evaluatePromo, evaluateBundlePromo } = require('../core/promoCodes');
const { findPartnerByCode, partnerOfferForCheckout, partnerSplit, accrueSubscriptionPayment, accrueAddonPayment } = require('../core/partnerProgram');
const { priceForCompany, REPORT_BUNDLE_PRICE_RUB } = require('../core/addons');
const { createRateLimiter } = require('../core/rateLimit');
const { checkClaimAllowed, recordClaim } = require('../core/loginRateLimit');

// Против перебора кодов (09.10.2026): гостевой тест открыт любому, токен без
// почты — без лимита простые коды вроде "ТЕСТ50" угадывались бы скриптом.
// 10 попыток за 10 минут с IP хватает человеку с опечатками.
const promoRateLimit = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: 'Слишком много попыток ввести промокод. Подождите 10 минут.',
});

const SUBSCRIPTION_PRICE_RUB = 1990;

async function ownerIsGuest(companyId) {
  const { rows } = await pool.query(
    `SELECT u.is_guest FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.company_id = $1 AND m.role = 'owner' LIMIT 1`,
    [companyId]
  );
  return !!rows[0]?.is_guest;
}

// ИИ-советник входит в подписку (20.09.2026, решение владельца: "все равно
// столько пользоваться не будут; если что — введём платно или поднимем цену
// подписки"). Раньше (06.09.2026) это была надбавка +990 ₽ с переключателем
// includeAi/toggle-ai — убрана целиком: цена подписки одна, доступ к ИИ
// определяется самим фактом оплаченной подписки (core/middleware/
// subscription.js requireAiAdvisorSubscription, companies.routes.js
// hasAiAccess). Столбцы ai_advisor_subscription_* на companies остаются в
// схеме как исторические, новым кодом не читаются.

const router = express.Router();

// Общая часть чек-аута для двух режимов ниже.
async function startCheckout({ companyId, description, returnUrl, savePaymentMethod, reportId, receiptEmail, amountRub, promoCodeId, discountRub, partnerProfileId, partnerShareRub }) {
  const payment = await createPayment({
    amountRub,
    description,
    returnUrl,
    savePaymentMethod,
    metadata: { companyId: String(companyId) },
    receiptEmail,
  });

  await pool.query(
    `INSERT INTO subscription_payments (company_id, yookassa_payment_id, amount_rub, status, is_recurring_charge, report_id, promo_code_id, discount_rub, partner_profile_id, partner_share_rub)
     VALUES ($1, $2, $3, 'pending', false, $4, $5, $6, $7, $8)`,
    [companyId, payment.id, amountRub, reportId || null, promoCodeId || null, discountRub || 0, partnerProfileId || null, partnerShareRub ?? null]
  );

  return payment;
}

// Предпросмотр цены с промокодом (09.10.2026) — до перехода к оплате, чтобы
// человек видел итоговую сумму. Та же проверка, что и в /checkout и
// /checkout-one-time ниже (core/promoCodes.js), так что цена не разойдётся.
// appliesTo: 'subscription' (страница «Подписка») или 'report' (гостевой
// тест с лендинга, AnonymousAudit.jsx).
router.post(
  '/promo/check',
  promoRateLimit,
  requireAuth,
  requireTenant,
  requireRole('owner', 'admin'),
  asyncHandler(async (req, res) => {
    const appliesTo = req.body?.appliesTo === 'report' ? 'report' : 'subscription';
    try {
      const { promo, discountRub, finalRub } = await evaluatePromo({
        code: req.body?.code,
        companyId: req.tenant.companyId,
        appliesTo,
        priceRub: SUBSCRIPTION_PRICE_RUB,
      });
      res.json({ code: promo.code, priceRub: SUBSCRIPTION_PRICE_RUB, discountRub, finalRub });
    } catch (err) {
      if (err.status) {
        if (await findPartnerByCode(req.body?.code)) {
          return res.status(400).json({ error: 'Это код партнёра. На подписку он скидку не даёт.' });
        }
        return res.status(err.status).json({ error: err.message });
      }
      throw err;
    }
  })
);

// Промокод на экране результата теста (24.10.2026, решение владельца: на
// любой вариант, цена меняется сразу на экране). Один запрос — цены всех
// трёх вариантов: заключение, документы, набор. Вариант, к которому код не
// подходит, приходит с error — фронт показывает его у этого варианта. Те же
// проверки, что в самих чек-аутах (checkout-one-time, addons.routes.js).
router.post(
  '/promo/quote',
  promoRateLimit,
  requireAuth,
  requireTenant,
  requireRole('owner', 'admin'),
  asyncHandler(async (req, res) => {
    const companyId = req.tenant.companyId;
    const { rows } = await pool.query('SELECT franchise_group_id FROM companies WHERE id = $1', [companyId]);
    const docsPriceRub = priceForCompany('document_templates', { inNetwork: !!rows[0]?.franchise_group_id }).priceRub;
    const code = req.body?.code;

    async function quote(fn) {
      try {
        const { promo, finalRub } = await fn();
        return { code: promo.code, finalRub };
      } catch (err) {
        if (err.status) return { error: err.message };
        throw err;
      }
    }
    const report = await quote(() => evaluatePromo({ code, companyId, appliesTo: 'report', priceRub: SUBSCRIPTION_PRICE_RUB }));
    const docs = await quote(() => evaluatePromo({ code, companyId, appliesTo: 'templates', priceRub: docsPriceRub }));
    const bundle = await quote(() => evaluateBundlePromo({
      code, companyId, reportPriceRub: SUBSCRIPTION_PRICE_RUB, docsPriceRub, bundlePriceRub: REPORT_BUNDLE_PRICE_RUB,
    }));
    if (report.error && docs.error && bundle.error) {
      const partner = await findPartnerByCode(code);
      if (partner) {
        const priced = (listRub) => ({ code: partner.code, finalRub: partnerSplit(listRub, partner.discount_percent).payRub });
        return res.json({
          code: partner.code,
          partner: true,
          discountPercent: partner.discount_percent,
          report: priced(SUBSCRIPTION_PRICE_RUB),
          docs: priced(docsPriceRub),
          bundle: priced(REPORT_BUNDLE_PRICE_RUB),
        });
      }
      return res.status(400).json({ error: bundle.error });
    }
    res.json({ code: (report.code || docs.code || bundle.code), report, docs, bundle });
  })
);

// Оформление подписки — создаёт первый платёж и просит ЮKassa сохранить
// способ оплаты, чтобы дальше списывать автоматически раз в месяц
// (chargeRecurringSubscriptions.js) без участия владельца/админа. Сумма
// записывается в companies ДО платежа — вебхук лишь подтверждает уже
// известную сумму, не выбирает её заново. Перезаписывает и старую сумму с
// надбавкой за ИИ (1990+990), если компания успела её включить до 20.09.2026.
router.post(
  '/checkout',
  requireAuth,
  requireTenant,
  // Оформить и снова включить автосписание — только владелец: отменить
  // может только он (оферта п. 5.5, 6.4.1), иначе администратор включал бы
  // списания, которые плательщик не может остановить (27.10.2026).
  requireRole('owner'),
  asyncHandler(async (req, res) => {
    // Промокод (09.10.2026) — снижает только сумму ЭТОГО первого платежа.
    // subscription_price_rub ниже остаётся полной ценой: по ней идут
    // автопродления, так скидка и не переходит на следующие месяцы.
    let promoResult = null;
    if (req.body?.promoCode) {
      try {
        promoResult = await evaluatePromo({
          code: req.body.promoCode,
          companyId: req.tenant.companyId,
          appliesTo: 'subscription',
          priceRub: SUBSCRIPTION_PRICE_RUB,
        });
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    }

    const { rows } = await pool.query(
      `UPDATE companies SET subscription_price_rub = $2 WHERE id = $1 RETURNING name`,
      [req.tenant.companyId, SUBSCRIPTION_PRICE_RUB]
    );
    const company = rows[0];
    const payment = await startCheckout({
      companyId: req.tenant.companyId,
      description: promoResult
        ? `Подписка «Безопасный бизнес» — ${company.name} (первый месяц, промокод ${promoResult.promo.code})`
        : `Подписка «Безопасный бизнес» — ${company.name}`,
      returnUrl: `${process.env.FRONTEND_URL}/subscription?payment=done`,
      savePaymentMethod: true,
      receiptEmail: req.user.email,
      amountRub: promoResult ? promoResult.finalRub : SUBSCRIPTION_PRICE_RUB,
      promoCodeId: promoResult?.promo.id,
      discountRub: promoResult?.discountRub,
    });
    res.json({ confirmationUrl: payment.confirmation.confirmation_url });
  })
);

// Разовая покупка ОДНОГО отчёта (19.08.2026, п.5 плана; исправлено в этот
// же день — см. миграцию 0091). Первая версия ставила companies.
// subscription_status='active' напрямую — владелец справедливо указал, что
// это делает разовую покупку СТРОГО ВЫГОДНЕЕ подписки: та же цена (1990 ₽),
// но постоянный доступ вообще ко всему (PDF отчётов + допечатка журналов +
// ИИ-советники), без повторных списаний — подписка в таком виде была бы
// бессмысленна, никто бы её не оформлял. Исправление: платёж привязан к
// КОНКРЕТНОМУ отчёту (reportId, обязателен) — открывает скачивание именно
// этого PDF навсегда (requirePaidPlan НЕ трогается, см. inline-проверку в
// report.routes.js), но НЕ подписку компании целиком — журналы и
// ИИ-советники (requirePaidPlan/requirePaidPlanOrFreeAddons) по-прежнему
// требуют настоящей подписки.
router.post(
  '/checkout-one-time',
  requireAuth,
  requireTenant,
  requireRole('owner', 'admin'),
  asyncHandler(async (req, res) => {
    const reportId = Number(req.body?.reportId);
    if (!reportId) return res.status(400).json({ error: 'Не указан отчёт для разблокировки' });

    const { rows: reportRows } = await pool.query(
      'SELECT id FROM security_reports WHERE id = $1 AND company_id = $2',
      [reportId, req.tenant.companyId]
    );
    if (reportRows.length === 0) return res.status(404).json({ error: 'Отчёт не найден' });

    // Промокод на отчёт (09.10.2026) — проверяем до того, как трогать email
    // гостя ниже: неверный код не должен наполовину сохранять данные.
    let promoResult = null;
    let partnerCode = req.body?.partnerCode;
    if (req.body?.promoCode) {
      try {
        promoResult = await evaluatePromo({
          code: req.body.promoCode,
          companyId: req.tenant.companyId,
          appliesTo: 'report',
          priceRub: SUBSCRIPTION_PRICE_RUB,
        });
      } catch (err) {
        if (err.status && await findPartnerByCode(req.body.promoCode)) partnerCode = req.body.promoCode;
        else if (err.status) return res.status(err.status).json({ error: err.message });
        else throw err;
      }
    }

    // Гость анонимного аудита (platform/anonymous-audit.routes.js,
    // 19.08.2026) — здесь, а не при создании гостевого аккаунта, впервые
    // указывает реальный email и явно принимает оферту/политику: именно тут
    // происходит реальное действие (платёж), где это по-настоящему нужно —
    // тот же принцип, что и у обычной регистрации (accepted_terms_at
    // проставляется при /auth/register, не раньше). Для НЕ-гостя (обычный
    // залогиненный владелец) оба поля игнорируются — у него уже есть
    // подтверждённый email и оферта принята при регистрации.
    const { rows: userRows } = await pool.query('SELECT is_guest, email FROM users WHERE id = $1', [req.user.id]);
    const isGuest = !!userRows[0]?.is_guest;
    // receiptEmail — нужен ниже для чека ЮKassa (54-ФЗ), не только для
    // сохранения в users; объявлен здесь, а не внутри if, чтобы был виден и
    // для не-гостя (req.user.email, у него уже подтверждённая почта).
    let receiptEmail = req.user.email;
    if (isGuest) {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Укажите email, на который прислать отчёт' });
      }
      if (!req.body?.acceptedTerms) {
        return res.status(400).json({ error: 'Нужно принять условия оферты и политики конфиденциальности' });
      }
      // Тот же лимит, что у /anonymous-audit/claim (27.10.2026): без него через
      // 409 на checkout можно перебирать, какие адреса уже клиенты.
      if (!(await checkClaimAllowed(req.user.id))) {
        return res.status(429).json({ error: 'Слишком много попыток. Попробуйте через 15 минут' });
      }
      await recordClaim(req.user.id);
      const existing = await pool.query('SELECT 1 FROM users WHERE lower(email) = $1 AND id != $2', [email, req.user.id]);
      if (existing.rows.length > 0) {
        return res.status(409).json({
          error: 'Этот email уже зарегистрирован на платформе — войдите в аккаунт, чтобы получить отчёт там',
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
    const partnerOffer = await partnerOfferForCheckout({
      code: partnerCode,
      userId: req.user.id,
      email: receiptEmail,
    });
    const listRub = SUBSCRIPTION_PRICE_RUB;
    const split = partnerOffer
      ? partnerSplit(listRub, promoResult ? 0 : partnerOffer.discountPercent, promoResult ? promoResult.finalRub : null)
      : null;
    const payment = await startCheckout({
      companyId: req.tenant.companyId,
      description: promoResult
        ? `Разовая покупка отчёта «Безопасный бизнес» — ${company.name} (промокод ${promoResult.promo.code})`
        : `Разовая покупка отчёта «Безопасный бизнес» — ${company.name}`,
      returnUrl: req.body?.returnTo === 'ready_pack'
        ? `${process.env.FRONTEND_URL}/gotovoe?payment=done`
        : `${process.env.FRONTEND_URL}/audit?payment=done`,
      savePaymentMethod: false,
      reportId,
      receiptEmail,
      amountRub: split ? split.payRub : listRub,
      promoCodeId: promoResult?.promo.id,
      discountRub: promoResult ? promoResult.discountRub : split ? listRub - split.payRub : 0,
      partnerProfileId: partnerOffer?.id,
      partnerShareRub: split ? split.shareRub : null,
    });
    res.json({ confirmationUrl: payment.confirmation.confirmation_url });
  })
);

// Отмена подписки (21.08.2026, владелец: "нужна отмена подписки уже
// сейчас") — НЕ удаляет и не трогает уже прошедшие списания, только
// останавливает будущие: chargeRecurringSubscriptions.js списывает только
// WHERE subscription_status = 'active', так что простого изменения статуса
// достаточно, отдельно "выключать" автосписание не нужно. Доступ к уже
// оплаченному функционалу не пропадает мгновенно — isSubscriptionActive()
// (core/middleware/subscription.js) сама разрешает доступ до конца текущего
// subscription_current_period_end, дальше сработает как обычная неактивная
// подписка. Если подписка уже не active (trial/cancelled/past_due) —
// отменять нечего, 400, а не молчаливый успех.
router.post(
  '/cancel',
  requireAuth,
  requireTenant,
  // Отменить подписку — решение того, кто платит (проверка 27.10.2026).
  requireRole('owner'),
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      `UPDATE companies SET subscription_status = 'cancelled'
       WHERE id = $1 AND subscription_status = 'active'
       RETURNING subscription_current_period_end`,
      [req.tenant.companyId]
    );
    if (rows.length === 0) {
      return res.status(400).json({ error: 'Активной подписки для отмены нет' });
    }
    res.json({ ok: true, accessUntil: rows[0].subscription_current_period_end });
  })
);

// Отменить отмену (21.08.2026) — пока оплаченный период ещё не закончился,
// передумавший владелец просто возвращается в 'active' одним кликом, без
// повторной оплаты и без похода в поддержку. После того как период истёк
// (isSubscriptionActive уже вернула бы false) — это уже не "передумал",
// а фактически новая подписка, для нового периода нужен /checkout заново,
// поэтому реактивация запрещена, если period_end уже в прошлом.
router.post(
  '/reactivate',
  requireAuth,
  requireTenant,
  // Оформить и снова включить автосписание — только владелец: отменить
  // может только он (оферта п. 5.5, 6.4.1), иначе администратор включал бы
  // списания, которые плательщик не может остановить (27.10.2026).
  requireRole('owner'),
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      `UPDATE companies SET subscription_status = 'active'
       WHERE id = $1 AND subscription_status = 'cancelled' AND subscription_current_period_end > now()
       RETURNING id`,
      [req.tenant.companyId]
    );
    if (rows.length === 0) {
      return res.status(400).json({ error: 'Восстановить эту подписку уже нельзя — оформите новую' });
    }
    res.json({ ok: true });
  })
);

// Вебхук ЮKassa — публичный маршрут (без requireAuth), ЮKassa стучится сюда
// сама, без пользовательской сессии. URL нужно один раз указать в настройках
// магазина ЮKassa: https://business-safe.ru/api/platform/subscription/webhook
// (сменился с lk.business-safe.ru/... при переезде на однодоменную схему,
// см. deploy/nginx.conf — если уже был указан старый URL в личном кабинете
// ЮKassa, его нужно обновить там вручную, отдельным шагом)
router.post(
  '/webhook',
  asyncHandler(async (req, res) => {
    const paymentId = req.body?.object?.id;
    if (!paymentId) return res.status(400).end();

    // Уведомления ЮKassa не подписаны — не доверяем статусу/сумме из тела
    // запроса, перепроверяем платёж напрямую через API по его id.
    let payment;
    try {
      payment = await getPayment(paymentId);
    } catch (err) {
      console.error('subscription webhook: getPayment failed', err);
      return res.status(200).end();
    }

    const { rows } = await pool.query(
      `SELECT sp.company_id, sp.amount_rub, sp.is_recurring_charge, sp.report_id, c.name AS company_name
       FROM subscription_payments sp JOIN companies c ON c.id = sp.company_id
       WHERE sp.yookassa_payment_id = $1`,
      [paymentId]
    );
    if (rows.length === 0) {
      // Не платёж за базовую подписку — проверяем по цепочке остальные
      // типы платежей, которые шлют уведомления на этот же URL (ЮKassa даёт
      // только один webhook-адрес на магазин): сперва подписка на
      // ИИ-управляющего (ai-advisor-subscription.routes.js, миграция 0090),
      // затем разовые надстройки (core/addons.js, миграция 0075).
      const handled = await handleAiAdvisorSubscriptionWebhook(paymentId, payment, res);
      if (handled) return;
      return handleAddonWebhook(paymentId, payment, res);
    }
    const {
      company_id: companyId,
      amount_rub: amountRub,
      is_recurring_charge: isRecurringCharge,
      report_id: reportId,
      company_name: companyName,
    } = rows[0];

    if (payment.status === 'succeeded') {
      // ЮKassa может прислать одно и то же уведомление повторно — второй раз
      // ничего не пересчитываем (иначе period_end сдвигался бы от нового
      // "сейчас", а дни подарочного месяца сгорали).
      const firstTime = await pool.query(
        `UPDATE subscription_payments SET status = 'succeeded', confirmed_at = now()
         WHERE yookassa_payment_id = $1 AND status <> 'succeeded'`,
        [paymentId]
      );
      if (firstTime.rowCount === 0) {
        await accrueSubscriptionPayment(paymentId);
        return res.status(200).end();
      }

      if (reportId) {
        // Разовая покупка ОДНОГО отчёта (миграция 0091) — НЕ трогает
        // subscription_status компании вообще, см. комментарий у
        // /checkout-one-time выше.
        await pool.query(
          `UPDATE security_reports SET unlocked_without_subscription = true WHERE id = $1 AND company_id = $2`,
          [reportId, companyId]
        );

        // 14.10.2026: к заключению — месяц кабинета, только из триала.
        // 19.11.2026: гость с экрана теста покупает файл на почту, подарок
        // кабинета в эту покупку не входит. Кто уже в кабинете — как раньше.
        if (!(await ownerIsGuest(companyId))) {
          await pool.query(
            `UPDATE companies SET subscription_status = 'gift', subscription_current_period_end = now() + interval '1 month'
             WHERE id = $1 AND subscription_status = 'trial'`,
            [companyId]
          );
        }

        // Гость анонимного аудита (19.08.2026) не может зайти и скачать
        // PDF сам (нет пароля) — no-op для обычных (не гостевых) покупателей,
        // см. fulfillGuestReport. Не должно ронять/задерживать ответ ЮKassa
        // на вебхук — письмо не критичнее самого факта оплаты.
        fulfillGuestReport({ companyId, reportId }).catch((err) =>
          console.error('fulfillGuestReport failed:', err)
        );
      } else {
        // 30.08.2026: пробовали отдельный бонус в 2 месяца на первый платёж —
        // владелец поправил, лишнее усложнение. Простая модель: бесплатный
        // месяц уже даёт триал при регистрации (companies.trial_ends_at,
        // auth.routes.js), а оплата — что с этой кнопки в PdfPaywallNotice,
        // что со страницы /subscription — всегда обычный один оплаченный
        // месяц, без специальных случаев.
        // Оформил подписку посреди подарочного месяца (gift) — оставшиеся
        // дни подарка не сгорают: месяц считается от конца подарка.
        const { rows: giftRows } = await pool.query(
          `SELECT subscription_current_period_end FROM companies
           WHERE id = $1 AND subscription_status = 'gift' AND subscription_current_period_end > now()`,
          [companyId]
        );
        const nextPeriodEnd = giftRows[0] ? new Date(giftRows[0].subscription_current_period_end) : new Date();
        nextPeriodEnd.setMonth(nextPeriodEnd.getMonth() + 1);
        if (payment.payment_method?.saved && payment.payment_method?.id) {
          await pool.query(
            `UPDATE companies SET subscription_status = 'active', subscription_current_period_end = $2,
                                   yookassa_payment_method_id = $3
             WHERE id = $1`,
            [companyId, nextPeriodEnd, payment.payment_method.id]
          );
        } else {
          await pool.query(
            `UPDATE companies SET subscription_status = 'active', subscription_current_period_end = $2 WHERE id = $1`,
            [companyId, nextPeriodEnd]
          );
        }
      }

      // Push владельцу платформы (обсуждение 09.08.2026) — и первый платёж,
      // и ежемесячное автосписание, и разовая покупка отчёта одинаково
      // интересны ("кто платит"). fire-and-forget, не должен задерживать
      // ответ ЮKassa на вебхук.
      sendPushToSuperAdmins({
        title: reportId ? 'Разовая покупка отчёта' : isRecurringCharge ? 'Автосписание прошло' : 'Новая оплата',
        body: `${companyName} — ${amountRub} ₽`,
        url: '/office/companies',
      }).catch((err) => console.error('sendPushToSuperAdmins (payment) failed:', err));
      await accrueSubscriptionPayment(paymentId);
    } else if (payment.status === 'canceled') {
      await pool.query(`UPDATE subscription_payments SET status = 'canceled' WHERE yookassa_payment_id = $1`, [paymentId]);
    }

    res.status(200).end();
  })
);

// payment — уже перепроверенный через getPayment() объект от ЮKassa
// (см. вызов выше), не доверяем повторно телу исходного запроса.
async function handleAddonWebhook(paymentId, payment, res) {
  const { rows } = await pool.query(
    `SELECT company_id, addon_key, amount_rub, report_id FROM addon_purchases WHERE yookassa_payment_id = $1`,
    [paymentId]
  );
  if (rows.length === 0) return res.status(200).end();
  const { company_id: companyId, addon_key: addonKey, amount_rub: amountRub, report_id: reportId } = rows[0];

  if (payment.status === 'succeeded') {
    // Повторное уведомление ЮKassa — ничего не делаем второй раз (иначе
    // второй push, второе письмо гостю и второй скан сайта).
    const firstTime = await pool.query(
      `UPDATE addon_purchases SET status = 'succeeded', confirmed_at = now()
       WHERE yookassa_payment_id = $1 AND status <> 'succeeded'`,
      [paymentId]
    );
    if (firstTime.rowCount === 0) {
      await accrueAddonPayment(paymentId);
      return res.status(200).end();
    }
    await notifyAddonPurchase({ companyId, addonKey, amountRub, withReport: !!reportId });

    if (addonKey === 'document_templates') {
      // Набор «заключение + документы» (24.10.2026, addons.routes.js) —
      // заключение открываем так же, как разовую покупку отчёта выше.
      if (reportId) {
        await pool.query(
          `UPDATE security_reports SET unlocked_without_subscription = true WHERE id = $1 AND company_id = $2`,
          [reportId, companyId]
        );
      }
      // Месяц кабинета — тому, кто покупает уже из кабинета. Гость с теста
      // (19.11.2026) получает файл, не подарочный месяц.
      if (!(await ownerIsGuest(companyId))) {
        await pool.query(
          `UPDATE companies SET subscription_status = 'gift', subscription_current_period_end = now() + interval '1 month'
           WHERE id = $1 AND subscription_status = 'trial'`,
          [companyId]
        );
      }
      // Гость с экрана результата теста — без пароля ему не войти и не
      // заполнить анкету; no-op для обычных покупателей. За набор — одно
      // письмо: заключение во вложении и что дальше с документами.
      if (reportId) {
        fulfillGuestReport({ companyId, reportId, withDocuments: true }).catch((err) =>
          console.error('fulfillGuestReport (bundle) failed:', err)
        );
      } else {
        fulfillGuestDocuments({ companyId }).catch((err) => console.error('fulfillGuestDocuments failed:', err));
      }
    }

    if (addonKey === 'website_check' && payment.metadata?.websiteCheckId) {
      const { rows: checkRows } = await pool.query('SELECT url FROM website_checks WHERE id = $1', [
        payment.metadata.websiteCheckId,
      ]);
      if (checkRows[0]) {
        runScanForPurchase(payment.metadata.websiteCheckId, checkRows[0].url).catch((err) =>
          console.error('runScanForPurchase failed:', err)
        );
      }
    }
    await accrueAddonPayment(paymentId);
  } else if (payment.status === 'canceled') {
    await pool.query(`UPDATE addon_purchases SET status = 'canceled' WHERE yookassa_payment_id = $1`, [paymentId]);
  }
  res.status(200).end();
}

module.exports = router;
