export const secureBackend = import.meta.env.VITE_SECURE_BACKEND === "true";
import { fetchApi } from "./apiResponse";
let deviceId;
let staffApproval;
export const getStaffApproval = () => staffApproval;
export async function api(
  path,
  { method = "GET", body, signal, timeoutMs } = {},
) {
  if (!deviceId) {
    deviceId = sessionStorage.getItem("cafe-device-id") || crypto.randomUUID();
    sessionStorage.setItem("cafe-device-id", deviceId);
  }
  let result;
  try {
    result = await fetchApi(
      fetch,
      `/api/${path}`,
      {
        method,
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "x-device-id": deviceId,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      },
      timeoutMs ?? (path === "health" ? 12000 : 65000),
    );
  } catch (error) {
    if (error.status === 401 && path !== "session")
      window.dispatchEvent(new Event("cafe-session-expired"));
    throw error;
  }
  if (path === "verify-pin" && result.approval) staffApproval = result.approval;
  return result;
}
