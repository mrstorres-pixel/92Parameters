const unavailable =
  "The café server is temporarily unavailable. Please try again.";
const timeout =
  "The café server is taking too long to respond. Please try again.";

export function responseFailure(status) {
  return [408, 504].includes(status)
    ? timeout
    : status >= 500
      ? unavailable
      : "The server returned an unexpected response. Please try again.";
}

// Hosting providers can return plain text or HTML when a function fails before
// our handler responds. Never show a JSON parser error or that raw error page.
export async function readApiResponse(response) {
  let result;
  try {
    result = JSON.parse(await response.text());
  } catch {
    throw Object.assign(new Error(responseFailure(response.status)), {
      status: response.status,
      code: "INVALID_API_RESPONSE",
    });
  }
  if (!result || typeof result !== "object")
    throw Object.assign(new Error(responseFailure(response.status)), {
      status: response.status,
      code: "INVALID_API_RESPONSE",
    });
  if (!response.ok)
    throw Object.assign(
      new Error(
        typeof result.message === "string"
          ? result.message
          : responseFailure(response.status),
      ),
      { status: response.status, code: result.code },
    );
  return result;
}

export async function fetchApi(fetcher, url, options = {}, timeoutMs = 65000) {
  const controller = new AbortController(),
    caller = options.signal;
  let timedOut = false;
  const cancel = () => controller.abort();
  if (caller?.aborted) cancel();
  else caller?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetcher(url, {
      ...options,
      signal: controller.signal,
    });
    return await readApiResponse(response);
  } catch (error) {
    if (caller?.aborted)
      throw Object.assign(new Error("Request cancelled."), {
        name: "AbortError",
      });
    if (timedOut)
      throw Object.assign(new Error(timeout), {
        status: 504,
        code: "REQUEST_TIMEOUT",
      });
    if (error.status !== undefined) throw error;
    throw Object.assign(
      new Error(
        "Could not reach the café. Check your internet connection and try again.",
      ),
      { code: "NETWORK_ERROR" },
    );
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", cancel);
  }
}
