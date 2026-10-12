-- MCP connections, external boards and items, item detail requests and project imports (ADR 0019).
-- Child rows reference their parent by (id, organizationId), so PostgreSQL keeps them in the parent's organization.

-- CreateTable
CREATE TABLE "McpConnection" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "authType" "McpAuthType" NOT NULL,
    "status" "McpConnectionStatus" NOT NULL DEFAULT 'connecting',
    "statusCode" TEXT,
    "boardProvider" "BoardProvider" NOT NULL DEFAULT 'none',
    "boardProviderSetByAdmin" BOOLEAN NOT NULL DEFAULT false,
    "secretCiphertext" BYTEA,
    "secretIv" BYTEA,
    "secretTag" BYTEA,
    "secretKeyVersion" INTEGER,
    "secretLast4" TEXT,
    "credentialRevision" INTEGER NOT NULL DEFAULT 0,
    "oauthMetadata" JSONB,
    "oauthClientId" TEXT,
    "oauthStateHash" TEXT,
    "oauthStateExpiresAt" TIMESTAMPTZ(3),
    "oauthStartedById" UUID,
    "pendingCiphertext" BYTEA,
    "pendingIv" BYTEA,
    "pendingTag" BYTEA,
    "pendingKeyVersion" INTEGER,
    "oauthCodeCiphertext" BYTEA,
    "oauthCodeIv" BYTEA,
    "oauthCodeTag" BYTEA,
    "oauthCodeKeyVersion" INTEGER,
    "authorizeUrl" TEXT,
    "serverName" TEXT,
    "serverVersion" TEXT,
    "toolsTruncated" BOOLEAN NOT NULL DEFAULT false,
    "lastCheckedAt" TIMESTAMPTZ(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "McpConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpTool" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT,
    "description" TEXT,
    "inputSchema" JSONB NOT NULL,
    "readOnlyHint" BOOLEAN,
    "destructiveHint" BOOLEAN,
    "discoveredAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "McpTool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalBoard" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT,
    "url" TEXT,
    "itemCount" INTEGER NOT NULL DEFAULT 0,
    "syncStatus" "BoardSyncStatus" NOT NULL DEFAULT 'never',
    "syncDetail" TEXT,
    "lastSyncedAt" TIMESTAMPTZ(3),
    "detailsFetchedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ExternalBoard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalItem" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "boardId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "key" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "descriptionTruncated" BOOLEAN NOT NULL DEFAULT false,
    "detailsFetchedAt" TIMESTAMPTZ(3),
    "detailsFailed" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT,
    "url" TEXT,
    "labels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assignee" TEXT,
    "externalUpdatedAt" TIMESTAMPTZ(3),
    "syncedAt" TIMESTAMPTZ(3) NOT NULL,
    "removedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ExternalItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalItemDetailRequest" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "boardId" UUID NOT NULL,
    "itemIds" UUID[],
    "requestedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalItemDetailRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectImport" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "connectionId" UUID,
    "provider" "BoardProvider" NOT NULL,
    "connectionName" TEXT NOT NULL,
    "boardName" TEXT NOT NULL,
    "boardExternalId" TEXT NOT NULL,
    "importedById" UUID NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectImportItem" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "importId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "externalItemId" UUID,
    "key" TEXT,
    "title" TEXT NOT NULL,
    "url" TEXT,

    CONSTRAINT "ProjectImportItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "McpConnection_oauthStateHash_key" ON "McpConnection"("oauthStateHash");

-- CreateIndex
CREATE INDEX "McpConnection_organizationId_status_idx" ON "McpConnection"("organizationId", "status");

-- CreateIndex
CREATE INDEX "McpConnection_status_lastCheckedAt_idx" ON "McpConnection"("status", "lastCheckedAt");

-- CreateIndex
CREATE INDEX "McpConnection_oauthStartedById_idx" ON "McpConnection"("oauthStartedById");

-- CreateIndex
CREATE INDEX "McpConnection_createdById_idx" ON "McpConnection"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "McpConnection_organizationId_name_key" ON "McpConnection"("organizationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "McpConnection_id_organizationId_key" ON "McpConnection"("id", "organizationId");

-- CreateIndex
CREATE INDEX "McpTool_organizationId_idx" ON "McpTool"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "McpTool_connectionId_name_key" ON "McpTool"("connectionId", "name");

-- CreateIndex
CREATE INDEX "ExternalBoard_organizationId_idx" ON "ExternalBoard"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalBoard_connectionId_externalId_key" ON "ExternalBoard"("connectionId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalBoard_id_organizationId_key" ON "ExternalBoard"("id", "organizationId");

-- CreateIndex
CREATE INDEX "ExternalItem_boardId_removedAt_externalUpdatedAt_id_idx" ON "ExternalItem"("boardId", "removedAt", "externalUpdatedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "ExternalItem_organizationId_idx" ON "ExternalItem"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalItem_boardId_externalId_key" ON "ExternalItem"("boardId", "externalId");

-- CreateIndex
CREATE INDEX "ExternalItemDetailRequest_organizationId_idx" ON "ExternalItemDetailRequest"("organizationId");

-- CreateIndex
CREATE INDEX "ExternalItemDetailRequest_connectionId_idx" ON "ExternalItemDetailRequest"("connectionId");

-- CreateIndex
CREATE INDEX "ExternalItemDetailRequest_boardId_idx" ON "ExternalItemDetailRequest"("boardId");

-- CreateIndex
CREATE INDEX "ExternalItemDetailRequest_requestedById_idx" ON "ExternalItemDetailRequest"("requestedById");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectImport_projectId_key" ON "ProjectImport"("projectId");

-- CreateIndex
CREATE INDEX "ProjectImport_connectionId_idx" ON "ProjectImport"("connectionId");

-- CreateIndex
CREATE INDEX "ProjectImport_importedById_idx" ON "ProjectImport"("importedById");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectImport_organizationId_idempotencyKey_key" ON "ProjectImport"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectImport_id_organizationId_key" ON "ProjectImport"("id", "organizationId");

-- CreateIndex
CREATE INDEX "ProjectImportItem_organizationId_idx" ON "ProjectImportItem"("organizationId");

-- CreateIndex
CREATE INDEX "ProjectImportItem_externalItemId_idx" ON "ProjectImportItem"("externalItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectImportItem_importId_position_key" ON "ProjectImportItem"("importId", "position");

-- AddForeignKey
ALTER TABLE "McpConnection" ADD CONSTRAINT "McpConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpConnection" ADD CONSTRAINT "McpConnection_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpConnection" ADD CONSTRAINT "McpConnection_oauthStartedById_fkey" FOREIGN KEY ("oauthStartedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpTool" ADD CONSTRAINT "McpTool_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpTool" ADD CONSTRAINT "McpTool_connectionId_organizationId_fkey" FOREIGN KEY ("connectionId", "organizationId") REFERENCES "McpConnection"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalBoard" ADD CONSTRAINT "ExternalBoard_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalBoard" ADD CONSTRAINT "ExternalBoard_connectionId_organizationId_fkey" FOREIGN KEY ("connectionId", "organizationId") REFERENCES "McpConnection"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalItem" ADD CONSTRAINT "ExternalItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalItem" ADD CONSTRAINT "ExternalItem_boardId_organizationId_fkey" FOREIGN KEY ("boardId", "organizationId") REFERENCES "ExternalBoard"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalItemDetailRequest" ADD CONSTRAINT "ExternalItemDetailRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalItemDetailRequest" ADD CONSTRAINT "ExternalItemDetailRequest_connectionId_organizationId_fkey" FOREIGN KEY ("connectionId", "organizationId") REFERENCES "McpConnection"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalItemDetailRequest" ADD CONSTRAINT "ExternalItemDetailRequest_boardId_organizationId_fkey" FOREIGN KEY ("boardId", "organizationId") REFERENCES "ExternalBoard"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalItemDetailRequest" ADD CONSTRAINT "ExternalItemDetailRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectImport" ADD CONSTRAINT "ProjectImport_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectImport" ADD CONSTRAINT "ProjectImport_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectImport" ADD CONSTRAINT "ProjectImport_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "McpConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectImport" ADD CONSTRAINT "ProjectImport_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectImportItem" ADD CONSTRAINT "ProjectImportItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectImportItem" ADD CONSTRAINT "ProjectImportItem_importId_organizationId_fkey" FOREIGN KEY ("importId", "organizationId") REFERENCES "ProjectImport"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectImportItem" ADD CONSTRAINT "ProjectImportItem_externalItemId_fkey" FOREIGN KEY ("externalItemId") REFERENCES "ExternalItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Integrity the database can enforce (ADR 0019, requirements analysis section 8).
ALTER TABLE "McpConnection" ADD CONSTRAINT "McpConnection_values_check" CHECK (
  ("statusCode" IS NULL OR "statusCode" IN ('auth_rejected', 'auth_expired', 'oauth_denied', 'unreachable', 'timeout',
    'blocked_address', 'protocol_error', 'too_large', 'key_unavailable'))
  -- A sealed value is four columns, all set or all null.
  AND num_nonnulls("secretCiphertext", "secretIv", "secretTag", "secretKeyVersion") IN (0, 4)
  AND num_nonnulls("pendingCiphertext", "pendingIv", "pendingTag", "pendingKeyVersion") IN (0, 4)
  AND num_nonnulls("oauthCodeCiphertext", "oauthCodeIv", "oauthCodeTag", "oauthCodeKeyVersion") IN (0, 4)
  AND num_nonnulls("oauthStateHash", "oauthStateExpiresAt") IN (0, 2)
  AND "credentialRevision" >= 0
  -- The sign-in link is followed by the browser: https, or http on a loopback host (development and e2e only).
  AND ("authorizeUrl" IS NULL OR "authorizeUrl" ~ '^https://' OR "authorizeUrl" ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?/')
);

-- External URLs are stored only when https (REQ-20), so the web never renders a javascript: or http: link.
ALTER TABLE "ExternalBoard" ADD CONSTRAINT "ExternalBoard_values_check" CHECK (
  "itemCount" >= 0 AND ("url" IS NULL OR "url" LIKE 'https://%')
);

ALTER TABLE "ExternalItem" ADD CONSTRAINT "ExternalItem_values_check" CHECK (
  ("url" IS NULL OR "url" LIKE 'https://%')
  AND char_length("title") <= 500
  AND char_length("description") <= 20000
  AND (NOT "detailsFailed" OR "detailsFetchedAt" IS NOT NULL)
);

ALTER TABLE "ExternalItemDetailRequest" ADD CONSTRAINT "ExternalItemDetailRequest_values_check" CHECK (
  "itemIds" IS NOT NULL AND cardinality("itemIds") BETWEEN 1 AND 50
);

ALTER TABLE "ProjectImportItem" ADD CONSTRAINT "ProjectImportItem_values_check" CHECK (
  "position" >= 1 AND ("url" IS NULL OR "url" LIKE 'https://%')
);

-- Live updates (ADR 0008, C-19): ids and statuses only; never names, URLs, status codes, secrets or ticket text.
-- A connection announces its insert, delete (status 'deleted'), and changes of status, sign-in link, provider and
-- last check; a rename or a credential change alone is silent (a replaced token also moves the status).
CREATE OR REPLACE FUNCTION aico_mcp_connection_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', OLD."organizationId", 'type', 'mcp_connection.status', 'connectionId', OLD.id, 'status', 'deleted'));
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD."authorizeUrl" IS DISTINCT FROM NEW."authorizeUrl"
     OR OLD."boardProvider" IS DISTINCT FROM NEW."boardProvider" OR OLD."lastCheckedAt" IS DISTINCT FROM NEW."lastCheckedAt" THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'mcp_connection.status', 'connectionId', NEW.id, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER mcp_connection_status_notify AFTER INSERT OR UPDATE OR DELETE ON "McpConnection"
  FOR EACH ROW EXECUTE FUNCTION aico_mcp_connection_status_notify();

-- A board announces its insert, delete (status 'deleted'), and changes of sync status, last sync and details fetch
-- (Amendment 2), at most a few per sync. Item rows never notify: the board row carries their changes.
CREATE OR REPLACE FUNCTION aico_external_board_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', OLD."organizationId", 'type', 'external_board.status', 'connectionId', OLD."connectionId",
      'boardId', OLD.id, 'status', 'deleted'));
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' OR OLD."syncStatus" IS DISTINCT FROM NEW."syncStatus" OR OLD."lastSyncedAt" IS DISTINCT FROM NEW."lastSyncedAt"
     OR OLD."detailsFetchedAt" IS DISTINCT FROM NEW."detailsFetchedAt" THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'external_board.status', 'connectionId', NEW."connectionId",
      'boardId', NEW.id, 'status', NEW."syncStatus"));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER external_board_status_notify AFTER INSERT OR UPDATE OR DELETE ON "ExternalBoard"
  FOR EACH ROW EXECUTE FUNCTION aico_external_board_status_notify();
