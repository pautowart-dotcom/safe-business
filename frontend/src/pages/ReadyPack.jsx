import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { AuthShell } from './Login.jsx';
import { Btn, Field, TextInput, Select, C, F } from '../ui/components.jsx';
import { AgreementCheckbox, PdConsentCheckbox, LegalFooter } from '../ui/LegalConsents.jsx';
import { partnerCodeForCheckout } from '../utils/partnerRef.js';
import { usePromoQuote } from '../utils/usePromoQuote.js';

const LEGAL = [
  ['self_employed', 'Самозанятый'],
  ['ip', 'ИП'],
  ['ooo', 'ООО'],
];

const SURVEY_KEY = 'bb_ready_pack_survey';

function readSavedSurvey() {
  try {
    const raw = sessionStorage.getItem(SURVEY_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved?.niches) || saved.niches.length === 0) return null;
    return saved;
  } catch {
    return null;
  }
}

function writeSavedSurvey(survey) {
  try {
    sessionStorage.setItem(SURVEY_KEY, JSON.stringify(survey));
  } catch {
    // Список уже на экране: без sessionStorage ответы просто не перенесутся после входа.
  }
}

function rub(n) {
  return `${Number(n).toLocaleString('ru-RU')} ₽`;
}

function Shell({ children, wide }) {
  return (
    <div className="auth-shell" style={{ overflowY: 'auto', overscrollBehaviorY: 'contain', WebkitOverflowScrolling: 'touch', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '24px 20px', fontFamily: F, background: C.bg }}>
      <div style={{ textAlign: 'center', marginBottom: 28, marginTop: 8 }}>
        <img src="/lk/brand/mark-on-light.svg" alt="" width="44" height="50" style={{ display: 'block', margin: '0 auto 12px' }} />
        <div style={{ fontSize: 24, fontWeight: 800, color: C.primary, letterSpacing: '-0.6px' }}>Безопасный бизнес</div>
      </div>
      <div style={{ width: '100%', maxWidth: wide ? 640 : 390, paddingBottom: 'max(64px, env(safe-area-inset-bottom, 0px) + 40px)' }}>
        {children}
        <LegalFooter />
      </div>
    </div>
  );
}

function uniqueFields(templates) {
  const fields = [];
  for (const t of templates) {
    for (const f of t.fields || []) {
      const existing = fields.find((x) => x.key === f.key);
      if (!existing) fields.push({ ...f });
      else if (f.required) existing.required = true;
    }
  }
  return fields;
}

export default function ReadyPack() {
  const { user, currentCompany, login, register, verifyCode, logout, accessLevel, refreshNiches } = useAuth();
  const [params] = useSearchParams();
  const paidReturn = params.get('payment') === 'done';

  const [mode, setMode] = useState('register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [pd, setPd] = useState(false);
  const [verifyEmail, setVerifyEmail] = useState(null);
  const [code, setCode] = useState('');
  const [authError, setAuthError] = useState('');
  const [busy, setBusy] = useState(false);

  const [pack, setPack] = useState(null);
  const [guestPack, setGuestPack] = useState(null);
  const [needAuth, setNeedAuth] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [niches, setNiches] = useState([]);
  const [legalForm, setLegalForm] = useState('ip');
  const [hasEmployees, setHasEmployees] = useState(false);
  const [paying, setPaying] = useState('');
  const [promo, setPromo] = useState(() => partnerCodeForCheckout() || '');
  const signedIn = !!(user && currentCompany);
  const { quote } = usePromoQuote(api, signedIn ? promo : '');

  const [templates, setTemplates] = useState(null);
  const [savedDetails, setSavedDetails] = useState({});
  const [formData, setFormData] = useState(null);
  const [docs, setDocs] = useState([]);
  const [docError, setDocError] = useState('');

  const waitingSession = !!localStorage.getItem('token') && !signedIn;

  async function loadPack() {
    const { data } = await api.get('/platform/ready-pack');
    setPack(data);
    setNiches(data.selected?.length ? data.selected : []);
    if (data.legalForm) setLegalForm(data.legalForm);
    if (data.hasEmployees != null) setHasEmployees(!!data.hasEmployees);
    return data;
  }

  useEffect(() => {
    if (signedIn) return undefined;
    let stop = false;
    const saved = readSavedSurvey();
    async function loadGuest() {
      try {
        const { data } = await api.get('/platform/ready-pack/public');
        if (stop) return;
        if (saved) {
          setNiches(saved.niches);
          if (saved.legalForm) setLegalForm(saved.legalForm);
          setHasEmployees(!!saved.hasEmployees);
          const listed = await api.post('/platform/ready-pack/public/list', saved);
          if (!stop) setGuestPack(listed.data);
        } else {
          setGuestPack({ niches: data.niches, prices: data.prices, surveyDone: false });
        }
        setLoadError('');
      } catch (err) {
        if (!stop) setLoadError(err.response?.data?.error || 'Не удалось загрузить список');
      }
    }
    loadGuest();
    return () => { stop = true; };
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn) return undefined;
    let stop = false;
    let tries = 0;
    async function tick() {
      try {
        let data = await loadPack();
        const saved = readSavedSurvey();
        if (saved && !data.surveyDone) {
          await api.post('/platform/ready-pack/survey', saved);
          await refreshNiches();
          data = await loadPack();
        }
        if (saved) sessionStorage.removeItem(SURVEY_KEY);
        if (stop) return;
        setNeedAuth(false);
        setLoadError('');
        if (paidReturn && !data.conclusionOpen && !data.documentsPurchased && tries < 8) {
          tries += 1;
          setTimeout(tick, 1500);
        }
      } catch (err) {
        if (!stop) setLoadError(err.response?.data?.error || 'Не удалось загрузить список');
      }
    }
    tick();
    return () => { stop = true; };
  }, [signedIn, paidReturn]);

  useEffect(() => {
    if (!signedIn || !pack?.documentsPurchased) return undefined;
    Promise.all([
      api.get('/modules/document-templates/templates'),
      api.get('/modules/document-templates/generated'),
    ])
      .then(([t, g]) => {
        setTemplates(t.data.templates || []);
        setSavedDetails(t.data.savedDetails || {});
        setDocs(g.data || []);
      })
      .catch((err) => setDocError(err.response?.data?.error || 'Не удалось загрузить документы'));
    return undefined;
  }, [signedIn, pack?.documentsPurchased]);

  const fields = useMemo(() => uniqueFields(templates || []), [templates]);

  async function submitRegister(e) {
    e.preventDefault();
    setAuthError('');
    if (!accepted || !pd) {
      setAuthError('Нужно принять соглашение и согласие на обработку данных');
      return;
    }
    setBusy(true);
    try {
      const result = await register({
        name, email, password, acceptedTerms: true, readyPack: true, industrySegment: 'beauty',
      });
      if (result?.requiresDeviceVerification) setVerifyEmail(result.email);
    } catch (err) {
      const msg = err.response?.data?.error || 'Не удалось зарегистрироваться';
      setAuthError(err.response?.status === 409 ? 'Этот адрес уже есть. Войдите — второй аккаунт не нужен.' : msg);
      if (err.response?.status === 409) setMode('login');
    } finally {
      setBusy(false);
    }
  }

  async function submitLogin(e) {
    e.preventDefault();
    setAuthError('');
    setBusy(true);
    try {
      const result = await login(email, password);
      if (result?.requiresDeviceVerification) setVerifyEmail(result.email);
    } catch (err) {
      setAuthError(err.response?.data?.error || 'Не удалось войти');
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e) {
    e.preventDefault();
    setAuthError('');
    setBusy(true);
    try {
      await verifyCode(verifyEmail, code);
    } catch (err) {
      setAuthError(err.response?.data?.error || 'Не удалось подтвердить код');
    } finally {
      setBusy(false);
    }
  }

  async function submitSurvey(e) {
    e.preventDefault();
    setLoadError('');
    setBusy(true);
    const survey = { niches, legalForm, hasEmployees };
    try {
      if (!signedIn) {
        const { data } = await api.post('/platform/ready-pack/public/list', survey);
        writeSavedSurvey(survey);
        setGuestPack(data);
        return;
      }
      await api.post('/platform/ready-pack/survey', survey);
      await refreshNiches();
      await loadPack();
    } catch (err) {
      setLoadError(err.response?.data?.error || 'Не удалось сохранить ответы');
    } finally {
      setBusy(false);
    }
  }

  function checkoutBody(extra = {}) {
    const partnerCode = quote?.partner ? quote.code : partnerCodeForCheckout();
    return {
      returnTo: 'ready_pack',
      ...(partnerCode ? { partnerCode } : {}),
      ...(quote && !quote.partner && quote.code ? { promoCode: quote.code } : {}),
      ...extra,
    };
  }

  async function pay(kind) {
    setPaying(kind);
    setLoadError('');
    try {
      let data;
      if (kind === 'report') {
        ({ data } = await api.post('/platform/subscription/checkout-one-time', checkoutBody({ reportId: pack.reportId })));
      } else if (kind === 'docs') {
        ({ data } = await api.post('/platform/addons/document_templates/checkout', checkoutBody()));
      } else {
        ({ data } = await api.post('/platform/addons/document_templates/checkout', checkoutBody({ withReportId: pack.reportId })));
      }
      window.location.href = data.confirmationUrl;
    } catch (err) {
      setLoadError(err.response?.data?.error || 'Не удалось начать оплату');
      setPaying('');
    }
  }

  async function downloadReport() {
    setLoadError('');
    try {
      const pdfRes = await api.get(`/modules/security/reports/${pack.reportId}/download`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([pdfRes.data], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'zaklyuchenie.pdf';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setLoadError(err.response?.data?.error || 'Не удалось скачать заключение');
    }
  }

  function openDocForm() {
    const next = {};
    fields.forEach((f) => {
      next[f.key] = savedDetails[f.key] || f.default || '';
    });
    setFormData(next);
    setDocError('');
  }

  async function generateDocs() {
    setBusy(true);
    setDocError('');
    try {
      await api.put('/modules/document-templates/details', formData);
      const { data } = await api.post('/modules/document-templates/generate-pack', {
        templateKeys: (templates || []).map((t) => t.key),
        data: formData,
      });
      setDocs((data.documents || []).map((d) => ({ ...d, templateTitle: d.templateTitle })));
      setFormData(null);
    } catch (err) {
      setDocError(err.response?.data?.error || 'Не удалось собрать документы');
    } finally {
      setBusy(false);
    }
  }

  if (waitingSession) {
    return <Shell><div style={{ color: C.secondary, fontSize: 14 }}>Загрузка…</div></Shell>;
  }

  if (verifyEmail && !signedIn) {
    return (
      <AuthShell>
        <form onSubmit={submitCode}>
          <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Код с почты</div>
          <div style={{ fontSize: 14, color: C.secondary, marginBottom: 16 }}>Мы отправили код на {verifyEmail}</div>
          {authError && <div className="alert alert-error">{authError}</div>}
          <Field label="Код">
            <TextInput value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" />
          </Field>
          <Btn type="submit" disabled={busy || code.trim().length < 4}>{busy ? 'Секунду…' : 'Подтвердить'}</Btn>
        </form>
      </AuthShell>
    );
  }

  if (!signedIn && needAuth) {
    return (
      <AuthShell>
        <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Чтобы открыть заключение</div>
        <div style={{ fontSize: 14, color: C.secondary, lineHeight: 1.45, marginBottom: 18 }}>
          Список уже можно смотреть. Аккаунт нужен, чтобы оплатить и скачать файлы. Ответы опроса сохранятся в этом аккаунте.
        </div>
        {authError && <div className="alert alert-error">{authError}</div>}
        {mode === 'register' ? (
          <form onSubmit={submitRegister}>
            <Field label="Имя"><TextInput value={name} onChange={(e) => setName(e.target.value)} required /></Field>
            <Field label="Почта"><TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
            <Field label="Пароль"><TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} /></Field>
            <AgreementCheckbox checked={accepted} onChange={setAccepted} />
            <PdConsentCheckbox checked={pd} onChange={setPd} purpose="account" />
            <Btn type="submit" disabled={busy}>{busy ? 'Секунду…' : 'Продолжить'}</Btn>
            <button type="button" onClick={() => { setMode('login'); setAuthError(''); }} style={{ width: '100%', background: 'none', border: 'none', cursor: 'pointer', color: C.subtle, fontSize: 13, marginTop: 14 }}>
              Уже есть аккаунт — войти
            </button>
          </form>
        ) : (
          <form onSubmit={submitLogin}>
            <Field label="Почта"><TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
            <Field label="Пароль"><TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
            <Btn type="submit" disabled={busy}>{busy ? 'Секунду…' : 'Войти'}</Btn>
            <button type="button" onClick={() => { setMode('register'); setAuthError(''); }} style={{ width: '100%', background: 'none', border: 'none', cursor: 'pointer', color: C.subtle, fontSize: 13, marginTop: 14 }}>
              Нет аккаунта — зарегистрироваться
            </button>
          </form>
        )}
        <button type="button" onClick={() => { setNeedAuth(false); setAuthError(''); }} style={{ width: '100%', background: 'none', border: 'none', cursor: 'pointer', color: C.subtle, fontSize: 13, marginTop: 14 }}>
          Вернуться к списку
        </button>
      </AuthShell>
    );
  }

  if (!signedIn) {
    if (!guestPack && !loadError) {
      return <Shell wide><div style={{ color: C.secondary, fontSize: 14 }}>Загрузка…</div></Shell>;
    }
    return (
      <Shell wide>
        {loadError && <div className="alert alert-error">{loadError}</div>}
        {guestPack && !guestPack.surveyDone && (
          <form onSubmit={submitSurvey}>
            <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 8 }}>Какие услуги и как оформлены</div>
            <div style={{ fontSize: 14, color: C.secondary, lineHeight: 1.45, marginBottom: 16 }}>
              Это не проверка точки. По ответам соберём общий список того, что обычно нужно таким услугам. Регистрация для этого не нужна.
            </div>
            <div style={{ fontSize: 13, fontWeight: 600, color: C.secondary, marginBottom: 8 }}>Услуги</div>
            {(guestPack.niches || []).map((n) => {
              const on = niches.includes(n.key);
              return (
                <label key={n.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 8, fontSize: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => setNiches((prev) => (on ? prev.filter((k) => k !== n.key) : [...prev, n.key]))}
                    style={{ marginTop: 3 }}
                  />
                  <span>{n.label}</span>
                </label>
              );
            })}
            <Field label="Оформление">
              <Select value={legalForm} onChange={(e) => setLegalForm(e.target.value)}>
                {LEGAL.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </Field>
            <Field label="Сотрудники">
              <Select value={hasEmployees ? 'yes' : 'no'} onChange={(e) => setHasEmployees(e.target.value === 'yes')}>
                <option value="no">Работаю один</option>
                <option value="yes">Есть сотрудники</option>
              </Select>
            </Field>
            <Btn type="submit" disabled={busy || niches.length === 0}>{busy ? 'Секунду…' : 'Показать список'}</Btn>
          </form>
        )}
        {guestPack?.surveyDone && (
          <>
            <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 8 }}>Что обычно нужно оформить</div>
            <div style={{ fontSize: 14, color: C.secondary, lineHeight: 1.45, marginBottom: 16 }}>
              Общий список по выбранным услугам. Это не проверка вашей точки и не персональный разбор. Подробности, штрафы и шаги — в заключении.
            </div>
            {(guestPack.groups || []).map((g) => (
              <div key={g.title} style={{ marginBottom: 18 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: C.secondary, marginBottom: 8 }}>{g.title}</div>
                {g.items.map((item) => (
                  <div key={item.title} style={{ padding: '12px 0', borderTop: `1px solid ${C.border}` }}>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>{item.title}</div>
                    {item.note && <div style={{ fontSize: 12, color: C.subtle, marginTop: 2 }}>{item.note}</div>}
                    <div style={{ fontSize: 13, color: C.secondary, lineHeight: 1.45, marginTop: 4 }}>{item.description}</div>
                  </div>
                ))}
              </div>
            ))}
            <div style={{ marginTop: 8, marginBottom: 20 }}>
              <Btn onClick={() => setNeedAuth(true)} style={{ marginBottom: 8 }}>
                {`Открыть заключение — ${rub(guestPack.prices?.reportRub)}`}
              </Btn>
              <Btn variant="secondary" onClick={() => setNeedAuth(true)} style={{ marginBottom: 8 }}>
                {`Заключение и документы — ${rub(guestPack.prices?.bundleRub)}`}
              </Btn>
              <Btn variant="secondary" onClick={() => setNeedAuth(true)}>
                {`Только документы — ${rub(guestPack.prices?.documentsRub)}`}
              </Btn>
            </div>
          </>
        )}
      </Shell>
    );
  }

  if (!pack && !loadError) {
    return <Shell wide><div style={{ color: C.secondary, fontSize: 14 }}>Загрузка…</div></Shell>;
  }

  const reportPrice = quote?.report?.finalRub ?? pack?.prices?.reportRub;
  const docsPrice = quote?.docs?.finalRub ?? pack?.prices?.documentsRub;
  const bundlePrice = quote?.bundle?.finalRub ?? pack?.prices?.bundleRub;

  return (
    <Shell wide>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
        <div style={{ fontSize: 13, color: C.subtle }}>{user.email}</div>
        <button type="button" onClick={logout} style={{ background: 'none', border: 'none', color: C.subtle, cursor: 'pointer', fontSize: 13 }}>Выйти</button>
      </div>

      {loadError && <div className="alert alert-error">{loadError}</div>}
      {paidReturn && pack && !pack.conclusionOpen && !pack.documentsPurchased && (
        <div style={{ fontSize: 14, color: C.secondary, marginBottom: 12 }}>Если оплата прошла, список откроется через несколько секунд.</div>
      )}

      {pack && !pack.surveyDone && (
        <form onSubmit={submitSurvey}>
          <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 8 }}>Какие услуги и как оформлены</div>
          <div style={{ fontSize: 14, color: C.secondary, lineHeight: 1.45, marginBottom: 16 }}>
            Это не проверка точки. По ответам соберём общий список того, что обычно нужно таким услугам.
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, color: C.secondary, marginBottom: 8 }}>Услуги</div>
          {(pack.niches || []).map((n) => {
            const on = niches.includes(n.key);
            return (
              <label key={n.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 8, fontSize: 14, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => setNiches((prev) => (on ? prev.filter((k) => k !== n.key) : [...prev, n.key]))}
                  style={{ marginTop: 3 }}
                />
                <span>{n.label}</span>
              </label>
            );
          })}
          <Field label="Оформление">
            <Select value={legalForm} onChange={(e) => setLegalForm(e.target.value)}>
              {LEGAL.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Сотрудники">
            <Select value={hasEmployees ? 'yes' : 'no'} onChange={(e) => setHasEmployees(e.target.value === 'yes')}>
              <option value="no">Работаю один</option>
              <option value="yes">Есть сотрудники</option>
            </Select>
          </Field>
          <Btn type="submit" disabled={busy || niches.length === 0}>{busy ? 'Секунду…' : 'Показать список'}</Btn>
        </form>
      )}

      {pack?.surveyDone && (
        <>
          <div style={{ fontSize: 20, fontWeight: 800, marginBottom: 8 }}>Что обычно нужно оформить</div>
          <div style={{ fontSize: 14, color: C.secondary, lineHeight: 1.45, marginBottom: 16 }}>
            Общий список по выбранным услугам. Это не проверка вашей точки и не персональный разбор.
            {pack.conclusionOpen ? ' Ниже — зачем пункт нужен и что обычно делают.' : ' Подробности, штрафы и шаги — в заключении.'}
          </div>

          {(pack.groups || []).map((g) => (
            <div key={g.title} style={{ marginBottom: 18 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: C.secondary, marginBottom: 8 }}>{g.title}</div>
              {g.items.map((item) => (
                <div key={item.title} style={{ padding: '12px 0', borderTop: `1px solid ${C.border}` }}>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{item.title}</div>
                  {item.note && <div style={{ fontSize: 12, color: C.subtle, marginTop: 2 }}>{item.note}</div>}
                  <div style={{ fontSize: 13, color: C.secondary, lineHeight: 1.45, marginTop: 4 }}>{item.description}</div>
                  {pack.conclusionOpen && (
                    <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.45 }}>
                      {item.fineText && <div><span style={{ color: C.subtle }}>Ответственность: </span>{item.fineText}</div>}
                      {item.normBase && <div style={{ marginTop: 4 }}><span style={{ color: C.subtle }}>Основание: </span>{item.normBase}</div>}
                      {item.solution && <div style={{ marginTop: 4 }}><span style={{ color: C.subtle }}>Что сделать: </span>{item.solution}</div>}
                      {item.howTo?.length > 0 && (
                        <ol style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                          {item.howTo.map((step) => <li key={step} style={{ marginBottom: 4 }}>{step}</li>)}
                        </ol>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}

          {!pack.conclusionOpen && (
            <div style={{ marginTop: 8, marginBottom: 20 }}>
              <Field label="Промокод, если есть">
                <TextInput value={promo} onChange={(e) => setPromo(e.target.value)} />
              </Field>
              <Btn onClick={() => pay('report')} disabled={!!paying || !pack.reportId} style={{ marginBottom: 8 }}>
                {paying === 'report' ? 'Секунду…' : `Открыть заключение — ${rub(reportPrice)}`}
              </Btn>
              <Btn variant="secondary" onClick={() => pay('bundle')} disabled={!!paying || !pack.reportId} style={{ marginBottom: 8 }}>
                {paying === 'bundle' ? 'Секунду…' : `Заключение и документы — ${rub(bundlePrice)}`}
              </Btn>
              <Btn variant="secondary" onClick={() => pay('docs')} disabled={!!paying}>
                {paying === 'docs' ? 'Секунду…' : `Только документы — ${rub(docsPrice)}`}
              </Btn>
            </div>
          )}

          {pack.conclusionOpen && (
            <div style={{ marginBottom: 20 }}>
              <Btn onClick={downloadReport}>Скачать заключение PDF</Btn>
              {!pack.documentsPurchased && (
                <Btn variant="secondary" onClick={() => pay('docs')} disabled={!!paying} style={{ marginTop: 8 }}>
                  {paying === 'docs' ? 'Секунду…' : `Документы — ${rub(docsPrice)}`}
                </Btn>
              )}
            </div>
          )}

          {pack.documentsPurchased && (
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 8 }}>Документы</div>
              {docError && <div className="alert alert-error">{docError}</div>}
              {!templates && <div style={{ fontSize: 14, color: C.secondary }}>Загрузка…</div>}
              {templates && formData === null && docs.length === 0 && (
                <>
                  <div style={{ fontSize: 14, color: C.secondary, lineHeight: 1.45, marginBottom: 12 }}>
                    Заполните реквизиты один раз — соберём PDF по выбранным услугам.
                  </div>
                  <Btn onClick={openDocForm}>Заполнить и собрать</Btn>
                </>
              )}
              {formData && (
                <div>
                  {fields.map((f) => (
                    <Field key={f.key} label={f.required ? `${f.label} *` : f.label}>
                      {f.options ? (
                        <Select value={formData[f.key] || ''} onChange={(e) => setFormData((prev) => ({ ...prev, [f.key]: e.target.value }))}>
                          {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                      ) : (
                        <TextInput value={formData[f.key] || ''} onChange={(e) => setFormData((prev) => ({ ...prev, [f.key]: e.target.value }))} />
                      )}
                    </Field>
                  ))}
                  <Btn onClick={generateDocs} disabled={busy}>{busy ? 'Собираем…' : 'Собрать PDF'}</Btn>
                </div>
              )}
              {docs.map((d) => (
                <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 0', borderTop: `1px solid ${C.border}` }}>
                  <span style={{ fontSize: 14 }}>{d.templateTitle}</span>
                  {d.downloadUrl && <a href={d.downloadUrl} target="_blank" rel="noreferrer" style={{ fontSize: 13, fontWeight: 700, color: C.primary }}>Скачать</a>}
                </div>
              ))}
            </div>
          )}

          {pack.cabinetOpen || accessLevel === 'full' ? (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 14, color: C.secondary, lineHeight: 1.45, marginBottom: 10 }}>
                Кабинет со сроками открыт. Можно внести даты документов — приложение напомнит заранее.
              </div>
              <Link to="/" style={{ fontWeight: 700, color: C.primary }}>Открыть кабинет</Link>
            </div>
          ) : (
            pack.conclusionOpen || pack.documentsPurchased ? (
              <div style={{ fontSize: 13, color: C.subtle, lineHeight: 1.45, marginTop: 8 }}>
                Купленное заключение и документы остаются у вас. Кабинет со сроками — на подарочный месяц после оплаты, дальше по подписке.{' '}
                <Link to="/subscription" style={{ color: C.primary }}>Подписка</Link>
              </div>
            ) : null
          )}
        </>
      )}
    </Shell>
  );
}
