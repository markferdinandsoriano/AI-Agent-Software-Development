-- MCP connections and board import enum values and types (ADR 0019, C-26). Separate migration: a value added by
-- ALTER TYPE ... ADD VALUE is usable only after the transaction that adds it commits, so nothing here uses them
-- (pattern of Phases 3-6). Timestamped after 20261011230000_github_connection (ADR 0018) so both branches merge in order.

-- CreateEnum
CREATE TYPE "McpAuthType" AS ENUM ('bearer', 'oauth');

-- CreateEnum
CREATE TYPE "McpConnectionStatus" AS ENUM ('pending_auth', 'connecting', 'connected', 'error', 'disabled');

-- CreateEnum
CREATE TYPE "BoardProvider" AS ENUM ('clickup', 'linear', 'jira', 'github_issues', 'none');

-- CreateEnum
CREATE TYPE "BoardSyncStatus" AS ENUM ('never', 'syncing', 'ok', 'partial', 'error');

-- AlterEnum
ALTER TYPE "JobKind" ADD VALUE 'mcp_oauth_discover';
ALTER TYPE "JobKind" ADD VALUE 'mcp_oauth_exchange';
ALTER TYPE "JobKind" ADD VALUE 'mcp_sync_tools';
ALTER TYPE "JobKind" ADD VALUE 'board_sync';
ALTER TYPE "JobKind" ADD VALUE 'item_details';
