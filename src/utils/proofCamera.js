// Keep the complete sensor frame. Browsers may otherwise crop to satisfy a
// requested width/height pair or reopen a camera at its previous digital zoom.
export async function openProofCamera(mediaDevices, deviceId = "") {
  const stream = await mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(deviceId
        ? { deviceId: { exact: deviceId } }
        : { facingMode: { ideal: "environment" } }),
      width: { ideal: 1600 },
      ...(mediaDevices.getSupportedConstraints?.().resizeMode
        ? { resizeMode: "none" }
        : {}),
    },
  });
  try {
    const track = stream.getVideoTracks?.()[0] || stream.getTracks()[0];
    const range = track.getCapabilities?.().zoom;
    const zoom = range && Number.isFinite(range.min) ? range : null;
    if (zoom && track.applyConstraints) {
      // Zoom control is optional; unsupported constraints must not block proof.
      try {
        await track.applyConstraints({ advanced: [{ zoom: zoom.min }] });
      } catch {}
    }
    let devices = [];
    try {
      devices = (await mediaDevices.enumerateDevices()).filter(
        (device) => device.kind === "videoinput" && device.deviceId,
      );
    } catch {}
    return {
      stream,
      devices,
      zoom,
      deviceId:
        track.getSettings?.().deviceId ||
        deviceId ||
        devices[0]?.deviceId ||
        "",
    };
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    throw error;
  }
}
