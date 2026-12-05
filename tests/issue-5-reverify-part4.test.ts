import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CameraService } from "../src/modules/camera/camera.service";
import { CameraRepository } from "../src/modules/camera/camera.repository";
import * as urlHelper from "../src/common/helpers/url.helper";
import { ERROR_CODE } from "../src/common/errors/error-code";

const SITE_A = "018f28a3-9b81-7000-8000-00000000000a";
const CAM_ID = "018f28a3-9b81-7000-8000-0000000000c1";

const unassignedUser = { id: "u-1", role: "SAFETY_MANAGER", siteIds: [] as string[] };
const siteAUser = { id: "u-2", role: "SAFETY_MANAGER", siteId: SITE_A };

function isForbidden(err: any) {
  assert.equal(err.statusCode, 403);
  assert.equal(err.code, ERROR_CODE.FORBIDDEN);
  return true;
}

describe("Issue #5: Re-verify Part 4 (camera empty list, fail-closed site access, url.helper drift, durable cascade)", () => {
  it("Item 1: GET /cameras returns 200 empty page for non-admin without assigned sites (no DB query)", async () => {
    let repoCalls = 0;
    const repo: any = {
      findAllCameras: async () => {
        repoCalls++;
        return { data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0 } };
      },
    };
    const service = new CameraService(repo, null as any);

    const res = await service.findAllCameras({ page: 2, limit: 10 } as any, unassignedUser);
    assert.deepEqual(res.data, []);
    assert.deepEqual(res.meta, { page: 2, limit: 10, total: 0, totalPages: 0 });
    assert.equal(repoCalls, 0);

    // Explicit foreign siteId is still rejected
    await assert.rejects(
      () => service.findAllCameras({ siteId: SITE_A } as any, unassignedUser),
      isForbidden,
    );
  });

  it("Item 2a: assertSiteAccess fails closed when target siteId is missing for non-admin", async () => {
    const repo: any = {
      findCameraById: async () => ({ id: CAM_ID, siteId: null, streamUrl: "rtsp://cam.example.com/s" }),
      findCameraByCode: async () => null,
      createCamera: async (d: any) => ({ id: CAM_ID, ...d }),
    };
    const service = new CameraService(repo, null as any);

    await assert.rejects(() => service.findCameraById(CAM_ID, siteAUser), isForbidden);
    await assert.rejects(
      () =>
        service.createCamera(
          { code: "CAM-X", name: "X", streamUrl: "rtsp://cam.example.com/s" } as any,
          "u-2",
          siteAUser,
        ),
      isForbidden,
    );

    // Admin and internal (no user context) calls remain unrestricted
    const asAdmin = await service.findCameraById(CAM_ID, { id: "a", role: "ADMIN" });
    assert.equal(asAdmin.id, CAM_ID);
    const internal = await service.findCameraById(CAM_ID);
    assert.equal(internal.id, CAM_ID);
  });

  it("Item 2b: local url.helper drops drifted HTTP redirect/DNS helpers with NODE_ENV fail-open defaults", () => {
    const exported = urlHelper as Record<string, unknown>;
    for (const name of [
      "isPublicHttpUrl",
      "resolveAndValidateDns",
      "resolveSafeRedirectChain",
      "isPrivateOrReservedHost",
    ]) {
      assert.equal(name in exported, false, `${name} should not be exported by camera url.helper`);
    }
    assert.equal(typeof urlHelper.isCloudMetadataOrLoopbackHost, "function");
    assert.equal(typeof urlHelper.resolveAndPinStreamHost, "function");

    const source = fs.readFileSync(
      path.resolve(__dirname, "../src/common/helpers/url.helper.ts"),
      "utf8",
    );
    assert.equal(source.includes('NODE_ENV !== "production"'), false);
  });

  it("Item 3: Site/Zone cascade handlers are idempotent for at-least-once delivery from site-service outbox", async () => {
    const calls: any[] = [];
    const db: any = {
      camera: {
        updateMany: async (args: any) => {
          calls.push(args);
          return { count: 0 };
        },
      },
    };
    const repo = new CameraRepository(db);

    await repo.softDeleteCamerasBySiteId(SITE_A);
    await repo.unassignCamerasByZoneId("018f28a3-9b81-7000-8000-0000000000z1");

    assert.equal(calls.length, 2);
    assert.equal(calls[0].where.siteId, SITE_A);
    assert.equal(calls[0].where.deletedAt, null);
    assert.equal(calls[1].where.deletedAt, null);
  });
});
