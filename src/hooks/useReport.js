import { useEffect, useState } from "react";
import { requestReport } from "../utils/reporting";

export default function useReport(name, params, reloadKey = 0, enabled = true) {
  const key = JSON.stringify(params);
  const [state, setState] = useState({
    status: "loading",
    data: null,
    error: null,
    key,
  });
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setState({ status: "loading", data: null, error: null, key });
    const requestParams = JSON.parse(key);
    // A report snapshot is expensive. Wait for typing to pause before querying.
    // Clear old rows immediately so exports/actions never use a stale filter.
    const delay = requestParams.p_search?.trim() ? 300 : 0;
    const timer = setTimeout(
      () =>
        requestReport(name, requestParams, controller.signal)
          .then((data) => {
            if (!controller.signal.aborted)
              setState({ status: "ready", data, error: null, key });
          })
          .catch((error) => {
            if (!controller.signal.aborted)
              setState({ status: "error", data: null, error, key });
          }),
      delay,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [name, key, reloadKey, enabled]);
  return state.key !== key || !enabled
    ? { status: "loading", data: null, error: null }
    : state;
}
