import { createContext, useContext, useEffect, useState } from 'react';
import { getCaptchaToken } from '../utils/captcha.js';
import api from '../api/client.js';
import { masterLabel, masterLabelGenitivePlural, masterLabelGenitiveSingular } from '../ui/roleLabels.js';
import { reachGoal } from '../utils/metrika.js';
import { inTelegram, telegramReady, telegramInitData, requestBotMessages } from '../utils/telegram.js';
import toast from '../ui/toast.js';

const AuthContext = createContext(null);

// Бэкенд использует двухшаговую авторизацию (docs/task.md: "один пользователь
// может иметь доступ к нескольким компаниям"): POST /auth/login выдаёт базовый
// токен (session: 'base') со списком компаний, но НЕ даёт доступа к данным
// компании — все модули требуют requireTenant, которому нужен токен со
// session: 'company'. Его получают отдельным вызовом POST /auth/select-company.
// Раньше фронтенд останавливался на первом шаге, поэтому первый же запрос
// Dashboard/модуля получал 401 "Выберите компанию для продолжения", и общий
// interceptor (api/client.js) принимал это за невалидный токен и разлогинивал.
export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    const stored = localStorage.getItem('user');
    return stored ? JSON.parse(stored) : null;
  });
  const [currentCompany, setCurrentCompany] = useState(() => {
    const stored = localStorage.getItem('currentCompany');
    return stored ? JSON.parse(stored) : null;
  });
  // Заполняется, когда у пользователя больше одной компании и нужно спросить,
  // с какой работать — Login.jsx рендерит выбор вместо формы входа.
  const [pendingCompanies, setPendingCompanies] = useState(null);
  // true, когда у пользователя вообще нет ни одной компании (например,
  // Super Admin впервые входит в интерфейс и ещё не завёл свой бизнес) —
  // Login.jsx рендерит форму создания компании вместо ошибки.
  const [needsCompany, setNeedsCompany] = useState(false);
  const [loading, setLoading] = useState(true);
  // Заставка (SplashScreen.jsx) должна быть видна минимум 2.5с при входе,
  // даже если сама проверка сессии (loading выше) отвечает быстрее — иначе
  // на телефоне, где сеть/сервер отвечают почти мгновенно, заставка мелькает
  // и не читается (жалоба владельца 12.08.2026). Таймер живёт здесь, а не в
  // PrivateRoute.jsx, потому что AuthProvider монтируется один раз на всю
  // сессию — PrivateRoute оборачивает ещё и отдельные вложенные роуты
  // (Клиенты/Визиты/Безопасность и т.д.), и таймер там пересчитывался бы
  // заново при каждом переходе между ними, показывая заставку на каждый клик.
  const [splashMinTimeElapsed, setSplashMinTimeElapsed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSplashMinTimeElapsed(true), 2500);
    return () => clearTimeout(timer);
  }, []);
  // Пакет 3, Этап 1.1: флаги модулей компании (сейчас — visits/clients,
  // остальные всегда включены). {} до первой загрузки — hasModule() до этого
  // момента считает всё доступным, чтобы не мигать нав-баром на типичном
  // случае (модуль включён), а не наоборот.
  const [modules, setModules] = useState({});
  // Ниши профиля безопасности (20.08.2026) — раньше нигде не читались на
  // фронте глобально, только внутри /security. Нужны здесь, чтобы термин
  // "Мастер"/"Сотрудник" (ui/roleLabels.js) мог зависеть от ниши компании
  // (клининг и т.п.) в любом месте приложения, не только в разделе
  // "Безопасность". GET /security/profile не требует доступа к самому
  // модулю "Безопасность" в нав-баре (owner-only там — только видимость
  // пункта меню), сам роут открыт любой роли компании.
  const [niches, setNiches] = useState([]);
  // Бесплатный уровень (18.10.2026, backend core/freeTier.js): 'full' |
  // 'free' | 'locked'. Приходит вместе с /platform/companies/current.
  const [accessLevel, setAccessLevel] = useState('full');

  function loadModules() {
    return api.get('/platform/modules').then((res) => {
      setModules(Object.fromEntries(res.data.map((m) => [m.key, m.enabled])));
    });
  }

  // Источник — /platform/companies/current (не /modules/security/profile),
  // потому что тот отдаёт 404, пока владелец не прошёл настоящий тест
  // безопасности, а термин ("Мастер"/"Сотрудник") должен быть верным сразу
  // после регистрации — используем signup_niche (companies.routes.js,
  // 20.08.2026) как временный источник, пока реального профиля ещё нет;
  // после прохождения теста niches там же заменяются настоящими.
  function loadNiches() {
    return api
      .get('/platform/companies/current')
      .then((res) => {
        setAccessLevel(res.data?.accessLevel || 'full');
        const real = res.data?.niches || [];
        setNiches(real.length > 0 ? real : (res.data?.signup_niche ? [res.data.signup_niche] : []));
      })
      .catch(() => setNiches([]));
  }

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) {
      // Telegram Mini App (18.10.2026): привязанный Telegram входит сразу,
      // без пароля. Не привязан или ошибка — обычная форма входа.
      if (inTelegram) {
        telegramReady()
          .then(() => {
            const initData = telegramInitData();
            if (!initData) return null;
            return api.post('/auth/telegram', { initData }).then((res) => (res.data.linked ? applyAuthResult(res.data) : null));
          })
          .catch(() => {})
          .finally(() => setLoading(false));
        return;
      }
      setLoading(false);
      return;
    }
    if (inTelegram) telegramReady();
    api
      .get('/auth/me')
      .then(async (res) => {
        const { user: u, companies, tenant } = res.data;
        localStorage.setItem('user', JSON.stringify(u));
        setUser(u);
        // Уже вошли в этом Telegram — привязываем тихо, чтобы следующий
        // вход был без пароля.
        if (inTelegram) linkTelegram(false);

        if (tenant) {
          applyCompany(tenant.companyId, companies, tenant.role, tenant.branchId);
          await Promise.all([loadModules(), loadNiches()]);
        } else if (companies.length === 0) {
          setNeedsCompany(true);
        } else if (companies.length === 1) {
          await selectCompany(companies[0].companyId);
        } else if (companies.length > 1) {
          setPendingCompanies(companies);
        }
      })
      .catch((err) => {
        // 402 (бесплатный период закончился, tenancy.js) — это ВАЛИДНАЯ
        // сессия, просто заблокированная по оплате: interceptor в
        // api/client.js уже сам ведёт на /subscription. Раньше clearSession()
        // срабатывал и на 402 тоже (loadModules() внутри .then() выше мог
        // упасть с 402), из-за чего человека выкидывало обратно на /login
        // вместо экрана оплаты — сессия была валидной, но её стирали сами.
        if (err.response?.status !== 402) {
          clearSession();
        }
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyCompany(companyId, companies, role, branchId) {
    const match = companies.find((c) => c.companyId === companyId);
    const cc = { id: companyId, name: match?.companyName, role, branchId };
    localStorage.setItem('currentCompany', JSON.stringify(cc));
    setCurrentCompany(cc);
    setPendingCompanies(null);
    setNeedsCompany(false);
  }

  // POST /platform/companies уже существует и именно для этого:
  // "владелец может завести дополнительную компанию под тем же аккаунтом" —
  // тот же эндпоинт покрывает и случай "ни одной компании ещё нет".
  // Требует только requireAuth, так что работает и на базовом токене.
  async function createCompany(name, industrySegment) {
    const res = await api.post('/platform/companies', { name, industrySegment });
    await selectCompany(res.data.companyId);
  }

  // Раньше единственный способ завести аккаунт-владельца — приглашение от
  // уже существующего владельца (accept-invite). Публичной регистрации
  // "с нуля" не было видно на /login вообще, хотя backend её поддерживал.
  // Аккаунт создаётся сразу, но токен выдаётся только после кода с почты
  // (backend/platform/auth.routes.js: loginOrRequireVerification) — первый
  // вход всегда с "неподтверждённого" устройства, поэтому регистрация и
  // подтверждение нового устройства при входе технически одно и то же.
  async function register({ name, email, password, companyName, industrySegment, niche, acceptedTerms, analyticsConsent, isFranchise, franchiseRegisteredTo, notYetOpen, readyPack }) {
    const captchaToken = await getCaptchaToken();
    const res = await api.post('/auth/register', { captchaToken, name, email, password, companyName, industrySegment, niche, acceptedTerms, analyticsConsent, isFranchise, franchiseRegisteredTo, notYetOpen: !!notYetOpen, readyPack: !!readyPack });
    reachGoal('register_done');
    return res.data; // { requiresDeviceVerification: true, email }
  }

  // Привязка Telegram после обычного входа внутри Telegram. Ошибки не
  // мешают входу: в худшем случае в следующий раз снова спросим пароль.
  async function linkTelegram(announce = true) {
    if (!inTelegram) return;
    try {
      await telegramReady();
      const initData = telegramInitData();
      if (!initData) return;
      await api.post('/auth/telegram/link', { initData });
      if (announce) toast('Telegram привязан — дальше без пароля');
      // Чтобы бот мог присылать напоминания о сроках (core/telegramBot.js).
      requestBotMessages();
    } catch { /* 409/503 — просто не привязали */ }
  }

  function applyAuthResult(data) {
    localStorage.setItem('token', data.token);
    localStorage.setItem('user', JSON.stringify(data.user));
    if (data.deviceToken) localStorage.setItem('deviceToken', data.deviceToken);
    setUser(data.user);
    setCurrentCompany(null);

    const { companies } = data;
    if (companies.length === 0) {
      setNeedsCompany(true);
      return;
    }
    if (companies.length === 1) {
      return selectCompany(companies[0].companyId);
    }
    setPendingCompanies(companies);
  }

  // Код с почты — общий шаг и после регистрации, и после входа с нового
  // устройства (см. комментарий у register выше).
  async function verifyCode(email, code) {
    // Снимок токена ДО запроса — см. комментарий в catch ниже про гонку
    // с конкурирующим запросом (16.09.2026, реальная жалоба владельца).
    const tokenBefore = localStorage.getItem('token');
    try {
      const res = await api.post('/auth/verify-code', { email, code });
      // Код уже принят сервером на этом этапе (иначе api.post выше бы упал) —
      // applyAuthResult уже успел записать token/user в localStorage до
      // возможного падения на select-company. Раньше любая ошибка здесь (даже
      // сетевой сбой на следующем шаге) ловилась в Login.jsx как "неверный
      // код", хотя сессия уже была сохранена — человек видел ошибку, но
      // обновление страницы всё равно пускало его (bootstrap в useEffect
      // подхватывал уже сохранённый токен). Помечаем ошибку отдельным флагом,
      // чтобы показать правильное сообщение вместо "код неверный".
      try {
        const result = await applyAuthResult(res.data);
        linkTelegram();
        return result;
      } catch (err) {
        err.codeAcceptedButFollowupFailed = true;
        throw err;
      }
    } catch (err) {
      // Гонка на уровне двух РАЗНЫХ запросов с одним и тем же (одноразовым)
      // кодом — например, автоподстановка кода почтовым клиентом на
      // телефоне почти одновременно с ручным нажатием "Подтвердить".
      // submittingRef в Login.jsx блокирует повторный сабмит В ПРЕДЕЛАХ
      // одной формы, но не спасает, если второй запрос пришёл откуда-то ещё
      // — один из двух запросов код принимает и логинит (пишет token в
      // localStorage синхронно, см. applyAuthResult), второй видит код уже
      // использованным и падает с "неверный". Раньше в этот момент
      // показывалась ошибка, хотя сессия уже реально создана — помогало
      // только обновление страницы. Проверяем: если во время ЭТОГО запроса
      // в localStorage появился новый токен, которого не было до него —
      // значит, конкурирующий запрос уже успешно вошёл, и это не настоящая
      // ошибка. Не трогаем codeAcceptedButFollowupFailed — та ветка уже сама
      // по себе означает "код принят", ей эта проверка не нужна.
      if (!err.codeAcceptedButFollowupFailed) {
        const tokenAfter = localStorage.getItem('token');
        if (tokenAfter && tokenAfter !== tokenBefore) {
          return;
        }
      }
      throw err;
    }
  }

  function clearSession() {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('currentCompany');
    setUser(null);
    setCurrentCompany(null);
    setPendingCompanies(null);
    setNeedsCompany(false);
    setModules({});
    setNiches([]);
  }

  // Меняет активный токен с базового на company-scoped (или переключает
  // компанию, если пользователь уже был внутри одной). Токен всегда один —
  // company-токен проходит и там, где достаточно requireAuth, так что после
  // выбора компании отдельно посылать базовый токен больше не нужно.
  async function selectCompany(companyId) {
    const res = await api.post('/auth/select-company', { companyId });
    localStorage.setItem('token', res.data.token);
    const cc = { id: res.data.company.id, name: res.data.company.name, role: res.data.role, branchId: res.data.branchId };
    localStorage.setItem('currentCompany', JSON.stringify(cc));
    setCurrentCompany(cc);
    setPendingCompanies(null);
    setModules({});
    setNiches([]);
    await Promise.all([loadModules(), loadNiches()]);
  }

  async function login(email, password) {
    const deviceToken = localStorage.getItem('deviceToken') || undefined;
    const res = await api.post('/auth/login', { email, password, deviceToken });
    if (res.data.requiresDeviceVerification) {
      return res.data; // { requiresDeviceVerification: true, email } — Login.jsx покажет ввод кода
    }
    const result = await applyAuthResult(res.data);
    linkTelegram();
    return result;
  }

  function logout() {
    clearSession();
  }

  // Принять приглашение по токену (страница /invite/:token). Бэкенд отвечает
  // тем же base-токеном, что и login/register, поэтому дальше — тот же шаг
  // selectCompany(companyId), что и при обычном входе с одной компанией.
  async function acceptInvite({ token, name, email, password, acceptedTerms, analyticsConsent }) {
    const res = await api.post('/auth/accept-invite', { token, name, email, password, acceptedTerms, analyticsConsent });
    localStorage.setItem('token', res.data.token);
    localStorage.setItem('user', JSON.stringify(res.data.user));
    setUser(res.data.user);
    setCurrentCompany(null);
    await selectCompany(res.data.companyId);
  }

  // Синхронизирует отображаемое имя компании (шапка, "Сменить компанию")
  // после переименования в Настройках — иначе оно оставалось бы старым
  // до следующего логина/select-company (localStorage/currentCompany
  // кэшируются с момента выбора компании).
  function renameCurrentCompany(name) {
    const cc = { ...currentCompany, name };
    localStorage.setItem('currentCompany', JSON.stringify(cc));
    setCurrentCompany(cc);
  }

  // Синхронизирует фото профиля в шапке сразу после загрузки (Настройки),
  // не дожидаясь следующего /auth/me.
  function setUserAvatar(avatarUrl) {
    const u = { ...user, avatar_url: avatarUrl };
    localStorage.setItem('user', JSON.stringify(u));
    setUser(u);
  }

  // Этап 11: отмечает вступительную инструкцию прочитанной — modal
  // (components/OnboardingModal.jsx) больше не показывается этому
  // пользователю. Обновляет user локально сразу, не дожидаясь /auth/me.
  async function markOnboardingSeen() {
    await api.patch('/auth/me', { onboardingSeen: true });
    const u = { ...user, onboarding_seen_at: new Date().toISOString() };
    localStorage.setItem('user', JSON.stringify(u));
    setUser(u);
  }

  // Открывает выбор компании заново (кнопка "Сменить компанию" в
  // настройках) — переиспользует тот же экран выбора, что и при логине.
  async function switchCompany() {
    const res = await api.get('/auth/me');
    localStorage.removeItem('currentCompany');
    setCurrentCompany(null);
    setPendingCompanies(res.data.companies);
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        accessLevel,
        isFreeTier: accessLevel === 'free',
        currentCompany,
        pendingCompanies,
        needsCompany,
        selectCompany,
        createCompany,
        switchCompany,
        renameCurrentCompany,
        setUserAvatar,
        markOnboardingSeen,
        // Единственный потребитель loading — PrivateRoute.jsx (гейт заставки) —
        // поэтому наружу отдаём уже объединённый флаг: реальная проверка сессии
        // ИЛИ ещё не прошли минимальные 2.5с показа заставки (см. splashMinTimeElapsed
        // выше). Больше loading нигде не читают, комбинировать здесь безопасно.
        loading: loading || !splashMinTimeElapsed,
        login,
        logout,
        register,
        verifyCode,
        acceptInvite,
        isOwner: currentCompany?.role === 'owner',
        isAdmin: currentCompany?.role === 'admin',
        // Этап 5: администратор управляет компанией наравне с владельцем
        // (кроме итоговой прибыли/маржи — это скрывается на бэкенде, не тут).
        // Используется везде, где раньше проверялось isOwner для доступа к
        // разделам/действиям, не связанным именно с итоговой прибылью.
        isManagement: currentCompany?.role === 'owner' || currentCompany?.role === 'admin',
        isSuperAdmin: !!user?.is_super_admin,
        // false только когда модуль явно выключен (см. комментарий у useState(modules))
        hasModule: (key) => modules[key] !== false,
        niches,
        refreshNiches: loadNiches,
        refreshModules: loadModules,
        masterLabel: masterLabel(niches),
        masterLabelGenitivePlural: masterLabelGenitivePlural(niches),
        masterLabelGenitiveSingular: masterLabelGenitiveSingular(niches),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
