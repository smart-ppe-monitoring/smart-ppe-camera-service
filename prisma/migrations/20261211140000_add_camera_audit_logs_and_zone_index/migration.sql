-- M3-25 & M3-27: Add index on cameras(zone_id) and create camera_audit_logs table for camera lifecycle audit trail
CREATE INDEX IF NOT EXISTS "cameras_zone_id_idx" ON "cameras" ("zone_id");

CREATE TABLE IF NOT EXISTS "camera_audit_logs" (
  "id" UUID NOT NULL DEFAULT uuid_generate_v7(),
  "camera_id" UUID NOT NULL,
  "actor_id" UUID,
  "action" VARCHAR(80) NOT NULL,
  "details" JSONB,
  "ip_address" VARCHAR(64),
  "user_agent" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "camera_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "camera_audit_logs_camera_id_created_at_idx" ON "camera_audit_logs" ("camera_id", "created_at");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'camera_audit_logs_camera_id_fkey'
  ) THEN
    ALTER TABLE "camera_audit_logs"
      ADD CONSTRAINT "camera_audit_logs_camera_id_fkey"
      FOREIGN KEY ("camera_id") REFERENCES "cameras"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
