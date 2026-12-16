import { create } from "zustand";
import { api, secureBackend } from "../utils/secureApi";
import db from "../db/database";
import { CATEGORIES } from "../config/categories";
import { useAuthStore } from "./authStore";
function verifyCatalog(data) {
  if (
    !data ||
    !Number.isSafeInteger(data.revision) ||
    !Array.isArray(data.categories) ||
    !Array.isArray(data.products) ||
    !data.categories.some((c) => c.parent_id === null)
  )
    throw new Error(
      "The products and categories could not be verified. Please retry.",
    );
  return data;
}

let pending,
  controller,
  requestId = 0,
  checking = false;
export const useCatalogStore = create((set) => ({
  data: null,
  status: "loading",
  error: null,
  refresh: async (force = false) => {
    if (pending && !force) return pending;
    if (force) controller?.abort();
    const id = ++requestId,
      abort = new AbortController();
    controller = abort;
    const staff = useAuthStore.getState().currentStaff;
    set({ status: "loading", data: null, error: null });
    pending = (async () => {
      try {
        let data;
        if (secureBackend)
          data = verifyCatalog(
            await api("pos-catalog", {
              signal: abort.signal,
              timeoutMs: 15000,
            }),
          );
        else {
          const categories = [];
          let n = 1;
          for (const [name, children] of Object.entries(CATEGORIES)) {
            const parent = n++;
            categories.push({ id: parent, name, parent_id: null });
            for (const child of children)
              categories.push({ id: n++, name: child, parent_id: parent });
          }
          data = {
            revision: 0,
            categories,
            products: await db.products.toArray(),
          };
        }
        if (
          id === requestId &&
          !abort.signal.aborted &&
          staff === useAuthStore.getState().currentStaff
        )
          set({ data, status: "ready", error: null });
      } catch (error) {
        if (id === requestId && !abort.signal.aborted)
          set({ data: null, status: "error", error });
      } finally {
        if (id === requestId) pending = null;
      }
    })();
    return pending;
  },
  check: async () => {
    if (pending || checking || !secureBackend) return;
    const current = useCatalogStore.getState().data;
    if (!current) return;
    const staff = useAuthStore.getState().currentStaff,
      id = requestId;
    checking = true;
    try {
      const data = await api(`pos-catalog?revision=${current.revision}`, {
        timeoutMs: 15000,
      });
      if (
        id === requestId &&
        staff === useAuthStore.getState().currentStaff &&
        !data.unchanged
      )
        set({ data: verifyCatalog(data), status: "ready", error: null });
    } catch (error) {
      if (id === requestId) set({ data: null, status: "error", error });
    } finally {
      checking = false;
    }
  },
  accept: (data) => {
    verifyCatalog(data);
    controller?.abort();
    ++requestId;
    pending = null;
    set({ data, status: "ready", error: null });
  },
}));
useAuthStore.subscribe((next, previous) => {
  if (next.currentStaff !== previous.currentStaff) {
    controller?.abort();
    ++requestId;
    pending = null;
    useCatalogStore.setState({ data: null, status: "loading", error: null });
  }
});
