import { useEffect, useMemo } from "react";
import { useCatalogStore } from "../stores/catalogStore";
import { useAuthStore } from "../stores/authStore";
export default function usePosCatalog() {
  const state = useCatalogStore();
  const staff = useAuthStore((s) => s.currentStaff);
  useEffect(() => {
    if (!staff) return;
    state.refresh();
    const check = () => {
      if (!document.hidden) {
        const store = useCatalogStore.getState();
        if (store.status === "error") store.refresh();
        else store.check();
      }
    };
    const timer = setInterval(check, 30000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [staff]);
  const groups = useMemo(() => {
    const output = Object.create(null);
    for (const category of state.data?.categories || [])
      if (category.parent_id === null)
        output[category.name] = (state.data.categories || [])
          .filter((c) => c.parent_id === category.id)
          .map((c) => c.name);
    return output;
  }, [state.data]);
  return { ...state, groups };
}
