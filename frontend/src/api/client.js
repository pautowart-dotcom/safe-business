import axios from 'axios';

// timeout — раньше не было вовсе: на медленном/нестабильном соединении
// запрос мог "зависнуть" навсегда, и тогда AuthContext (useEffect с
// api.get('/auth/me')) никогда не доходил до .finally(() => setLoading(false))
// — экран замирал на "Загрузка..." бесконечно, без единой ошибки, и
// обновление страницы просто начинало тот же бесконечный запрос заново.
// 20 секунд — достаточно даже для плохого канала, но гарантирует, что
// приложение хоть когда-нибудь покажет ошибку вместо вечного зависания.
const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 20000,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      // На каждой странице параллельно летит несколько запросов — если токен
      // протух, все они получают 401 почти одновременно, и раньше каждый
      // независимо дёргал window.location.href, обрывая страницу жёстким
      // переходом посреди того, как React ещё обрабатывает остальные из
      // Promise.all(). Guard ниже не даёт делать это больше одного раза и
      // пропускает редирект, если мы и так уже на /login.
      // Абсолютный путь без префикса /lk/ (баг): приложение живёт под /lk/,
      // а голый /login на сервере ни во что не попадает и отдаётся лендингом
      // (единственный catch-all на корне домена, см. deploy/nginx.conf) —
      // 401 на /auth/login (например, просто неверный пароль) вместо
      // сообщения об ошибке молча перекидывал на маркетинговую страницу.
      if (window.location.pathname !== '/lk/login' && !window.__redirectingToLogin) {
        window.__redirectingToLogin = true;
        window.location.href = '/lk/login';
      }
    }
    // Бесплатный период закончился (backend/core/middleware/tenancy.js) —
    // тот же guard от параллельных запросов, что и для 401 выше.
    if (error.response?.status === 402 && error.response?.data?.requiresSubscription) {
      const path = window.location.pathname;
      // Вход без теста живёт на /lk/gotovoe: закрытый кабинет не должен
      // уводить человека на экран подписки посреди списка.
      if (path !== '/lk/subscription' && path !== '/lk/gotovoe' && !window.__redirectingToSubscription) {
        window.__redirectingToSubscription = true;
        window.location.href = '/lk/subscription';
      }
    }
    // Бесплатный уровень (18.10.2026): платный раздел отвечает 402 paidFeature —
    // без перехода на страницу подписки, Layout.jsx показывает шторку
    // «Это входит в подписку».
    // silentPaid: true в настройках запроса — фоновый запрос (например, выручка
    // на главной), его отказ не должен открывать шторку.
    if (error.response?.status === 402 && error.response?.data?.paidFeature && !error.config?.silentPaid) {
      window.dispatchEvent(new CustomEvent('paid-feature'));
    }
    return Promise.reject(error);
  }
);

export default api;
