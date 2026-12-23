-- 23.12.2026. Вход «готовое заключение» без теста.
-- Аккаунт настоящий, пробный кабинет не открывается: trial_ends_at = now().
-- Общее заключение — отдельный отчёт без сессии теста.

ALTER TABLE companies ADD COLUMN IF NOT EXISTS ready_pack BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE security_reports ALTER COLUMN session_id DROP NOT NULL;

ALTER TABLE security_reports ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'audit';
