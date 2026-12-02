-- CAM-P1-01: Replace global unique index on cameras(code) with a partial unique index for active (non-soft-deleted) cameras
DROP INDEX IF EXISTS "cameras_code_key";
CREATE UNIQUE INDEX "cameras_code_active_key" ON "cameras" ("code") WHERE "deleted_at" IS NULL;
