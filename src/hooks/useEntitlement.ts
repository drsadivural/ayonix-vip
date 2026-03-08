import { useState, useEffect, useCallback } from "react";
import { checkEntitlement } from "@/hooks/useBillingApi";

export function useFeatureEntitled(feature: string) {
  const [entitled, setEntitled] = useState(true);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    checkEntitlement({ feature })
      .then((res) => { if (!cancelled) setEntitled(res.entitled !== false); })
      .catch(() => { if (!cancelled) setEntitled(true); }) // fail-open
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [feature]);

  return { entitled, loading };
}

export function useResourceEntitled(resource: string, currentCount: number) {
  const [entitled, setEntitled] = useState(true);
  const [limit, setLimit] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const recheck = useCallback(async () => {
    try {
      const res = await checkEntitlement({ resource, current_count: currentCount });
      setEntitled(res.entitled !== false);
      setLimit(res.unlimited ? null : (res.limit ?? null));
    } catch {
      setEntitled(true);
    }
    setLoading(false);
  }, [resource, currentCount]);

  useEffect(() => { recheck(); }, [recheck]);

  return { entitled, limit, loading, recheck };
}
