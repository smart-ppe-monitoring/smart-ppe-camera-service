import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CameraService } from "../src/modules/camera/camera.service";
import { CameraRepository } from "../src/modules/camera/camera.repository";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";

describe("GRP-P2-02 Camera Service Hardening", () => {
  it("GET camera config returns in-memory default without DB mutation", async () => {
    let upsertCalls = 0;
    const service = new CameraService({
      findCameraById: async (id: string) => ({ id, code: "CAM-01", siteId: "s1" }),
      findCameraConfig: async () => null,
      upsertCameraConfig: async () => {
        upsertCalls += 1;
        return {};
      },
    } as any);

    const cfg: any = await service.getCameraConfig("018f0000-0000-7000-8000-000000000010");
    assert.equal(upsertCalls, 0);
    assert.equal(cfg.isDefault, true);
    assert.equal(cfg.id, null);
    assert.equal(cfg.captureFps, 10);
  });

  it("CameraRepository.deleteCameraStreamAtomic locks camera row and blocks deleting last stream atomically", async () => {
    let txLocked = false;
    let remainingCount = 2;

    const fakeDb = {
      $transaction: async (fn: (tx: any) => Promise<any>) => {
        const tx = {
          $queryRaw: async () => {
            txLocked = true;
            return [{ id: "cam-1" }];
          },
          cameraStream: {
            count: async () => remainingCount,
            delete: async ({ where }: any) => {
              remainingCount -= 1;
              return { id: where.id, streamUrl: "rtsp://cam/s1" };
            },
          },
        };
        return fn(tx);
      },
    } as any;

    const repo = new CameraRepository(fakeDb);
    const first = await repo.deleteCameraStreamAtomic("stream-1", "cam-1");
    assert.equal(txLocked, true);
    assert.equal(first.id, "stream-1");

    await assert.rejects(
      () => repo.deleteCameraStreamAtomic("stream-2", "cam-1"),
      (err: any) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.code === ERROR_CODE.BAD_REQUEST,
    );
  });
});
