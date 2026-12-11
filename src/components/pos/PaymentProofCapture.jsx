import React, { useEffect, useRef, useState } from "react";
import { api } from "../../utils/secureApi";
import { openProofCamera } from "../../utils/proofCamera";
import "../../styles/pos.css";

export default function PaymentProofCapture({
  method,
  amountCents,
  checkoutKey,
  proof,
  onProof,
  disabled,
}) {
  const video = useRef(null),
    stream = useRef(null),
    mounted = useRef(true);
  const [camera, setCamera] = useState(false),
    [image, setImage] = useState(null),
    [busy, setBusy] = useState(false),
    [devices, setDevices] = useState([]),
    [deviceId, setDeviceId] = useState(""),
    [zoom, setZoom] = useState(null),
    [error, setError] = useState("");
  const stop = () => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop();
    };
  }, []);
  useEffect(() => {
    if (camera && video.current) {
      video.current.srcObject = stream.current;
      video.current.play().catch(() => {});
    }
  }, [camera, deviceId]);
  async function open(selectedDevice = deviceId) {
    setBusy(true);
    setCamera(false);
    try {
      setError("");
      stop();
      const {
        stream: next,
        devices: available,
        zoom: zoomRange,
        deviceId: activeDevice,
      } = await openProofCamera(navigator.mediaDevices, selectedDevice);
      if (!mounted.current) {
        next.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = next;
      setDevices(available);
      setDeviceId(activeDevice);
      setZoom(zoomRange);
      setCamera(true);
      setImage(null);
    } catch (e) {
      if (mounted.current)
        setError(
          e.name === "NotAllowedError"
            ? "Allow camera access for this site in your browser settings, then try again."
            : "Camera unavailable. This payment method needs a fresh photo.",
        );
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function capture() {
    if (!video.current?.videoWidth) return;
    const canvas = document.createElement("canvas"),
      scale = Math.min(
        1,
        1600 / Math.max(video.current.videoWidth, video.current.videoHeight),
      );
    canvas.width = Math.round(video.current.videoWidth * scale);
    canvas.height = Math.round(video.current.videoHeight * scale);
    canvas
      .getContext("2d")
      .drawImage(video.current, 0, 0, canvas.width, canvas.height);
    let data = canvas.toDataURL("image/jpeg", 0.78);
    if (data.length > 1_350_000) data = canvas.toDataURL("image/jpeg", 0.5);
    if (data.length > 1_350_000) {
      setError("Photo is too large. Retake from slightly further away.");
      return;
    }
    setImage(data);
    stop();
    setCamera(false);
  }
  async function upload() {
    setBusy(true);
    setError("");
    try {
      const saved = await api("proofs", {
        method: "POST",
        body: { method, amountCents, checkoutKey, image: image.split(",")[1] },
      });
      onProof(saved);
      setImage(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="payment-proof">
      <h3>{method} · payment photo required</h3>
      <p>
        Capture the approval receipt or transfer confirmation. Keep full card
        numbers and security codes out of the photo.
      </p>
      {proof ? (
        <p role="status">Photo uploaded for this payment portion ✓</p>
      ) : (
        <>
          {camera && (
            <>
              {devices.length > 1 && (
                <label className="form-group">
                  Camera
                  <select
                    className="form-select"
                    aria-label={`${method} camera selection`}
                    value={deviceId}
                    disabled={busy || disabled}
                    onChange={(e) => open(e.target.value)}
                  >
                    {devices.map((device, index) => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.label || `Camera ${index + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {zoom && (
                <button
                  className="btn btn-secondary"
                  disabled={busy || disabled}
                  onClick={async () => {
                    try {
                      await stream.current
                        ?.getVideoTracks()[0]
                        ?.applyConstraints({ advanced: [{ zoom: zoom.min }] });
                    } catch {
                      setError(
                        "This camera could not change zoom. Try another camera above.",
                      );
                    }
                  }}
                >
                  Widest view
                </button>
              )}
              <video
                ref={video}
                autoPlay
                playsInline
                muted
                aria-label={`${method} proof camera`}
              />
              <button
                className="btn btn-primary"
                disabled={disabled}
                onClick={capture}
              >
                Take photo
              </button>
            </>
          )}
          {image && (
            <>
              <img src={image} alt={`${method} proof preview`} />
              <button
                className="btn btn-primary"
                onClick={upload}
                disabled={busy || disabled}
              >
                {busy ? "Uploading…" : "Use this photo"}
              </button>
            </>
          )}
          {!camera && (
            <button
              className="btn btn-secondary"
              disabled={busy || disabled}
              onClick={() => open()}
            >
              {image ? "Retake photo" : "Open camera"}
            </button>
          )}
        </>
      )}
      {proof && (
        <button
          className="btn btn-secondary"
          disabled={disabled}
          onClick={() => {
            onProof(null);
            open();
          }}
        >
          Retake photo
        </button>
      )}
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
