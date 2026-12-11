import test from "node:test";
import assert from "node:assert/strict";
import { openProofCamera } from "../src/utils/proofCamera.js";

test("proof cameras keep the full frame, reset zoom, and allow explicit lens selection", async () => {
  const calls = [],
    zooms = [];
  const track = {
    getCapabilities: () => ({ zoom: { min: 1, max: 10 } }),
    getSettings: () => ({ deviceId: "rear-wide" }),
    applyConstraints: async (c) => zooms.push(c),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const devices = {
    getUserMedia: async (c) => {
      calls.push(c);
      return stream;
    },
    getSupportedConstraints: () => ({ resizeMode: true }),
    enumerateDevices: async () => [
      { kind: "videoinput", deviceId: "rear-wide", label: "Back camera" },
      { kind: "videoinput", deviceId: "tele", label: "Telephoto" },
      { kind: "audioinput", deviceId: "mic" },
    ],
  };
  const result = await openProofCamera(devices);
  assert.equal(
    calls[0].video.height,
    undefined,
    "A forced 4:3 height must not crop a native wide sensor",
  );
  assert.equal(calls[0].video.resizeMode, "none");
  assert.deepEqual(calls[0].video.facingMode, { ideal: "environment" });
  assert.deepEqual(zooms[0], { advanced: [{ zoom: 1 }] });
  assert.equal(result.devices.length, 2);
  assert.equal(result.deviceId, "rear-wide");
  await openProofCamera(devices, "tele");
  assert.deepEqual(calls[1].video.deviceId, { exact: "tele" });
  assert.equal(calls[1].video.facingMode, undefined);
});
test("missing or rejected optional camera controls never block fresh photos", async () => {
  const track = {};
  const stream = { getTracks: () => [track] };
  const media = { getUserMedia: async () => stream };
  assert.equal((await openProofCamera(media)).stream, stream);
  track.getCapabilities = () => ({ zoom: { min: 1, max: 5 } });
  track.applyConstraints = async () => {
    throw new Error("Unsupported");
  };
  media.enumerateDevices = async () => {
    throw new Error("Unavailable");
  };
  const result = await openProofCamera(media);
  assert.equal(result.stream, stream);
  assert.deepEqual(result.devices, []);
});
test("camera permission failures stay actionable and failed setup releases tracks", async () => {
  await assert.rejects(
    openProofCamera({
      getUserMedia: async () => {
        throw Object.assign(new Error("Denied"), { name: "NotAllowedError" });
      },
    }),
    { name: "NotAllowedError" },
  );
  let stopped = false;
  const track = {
    stop: () => {
      stopped = true;
    },
    getCapabilities: () => {
      throw new Error("Device disconnected");
    },
  };
  await assert.rejects(
    openProofCamera({
      getUserMedia: async () => ({ getTracks: () => [track] }),
    }),
    /disconnected/,
  );
  assert.ok(stopped);
});
