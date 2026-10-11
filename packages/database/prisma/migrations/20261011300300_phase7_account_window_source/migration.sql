-- Phase 7 (REAL-1): Codex windows are read after each call from `codex app-server` (`account/rateLimits/read`), stored
-- with source `account`. Same checks otherwise.
ALTER TABLE "ProviderUsageWindow" DROP CONSTRAINT "ProviderUsageWindow_values_check";
ALTER TABLE "ProviderUsageWindow" ADD CONSTRAINT "ProviderUsageWindow_values_check" CHECK (
  "window" IN ('five_hour', 'seven_day')
  AND "utilization" >= 0
  AND "source" IN ('event', 'error', 'account')
  AND ("status" IS NULL OR length("status") <= 40)
  AND ("limitType" IS NULL OR length("limitType") <= 40)
  AND ("cliVersion" IS NULL OR length("cliVersion") <= 40));
