"use client";
// Where the configurator's "what if" prices come from (option differences, gifts, kits, the instant price).
// Staff pages: the engine runs in the browser on the full catalogue (unchanged). Customer pages: the browser has no
// rates and no engine — the selections are sent to the server in small batches and the results come back.
// Either way `run()` is synchronous: a customer's price not fetched yet is null for a moment (the caller shows the
// last figure or nothing), and the components re-render when it arrives.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { price, type Catalog, type PriceResult, type Selection } from "../engine";

export type Discount = { amount: number; reason: string } | null;
export interface Pricer {
  /** The price of a selection; null when it cannot be priced; undefined while a customer's preview is on its way. */
  run: (s: Selection, opt?: { discount?: Discount }) => PriceResult | null | undefined;
  /** Changes whenever new previews arrive (use in memo dependencies). */
  version: number;
}

const Ctx = createContext<Pricer | null>(null);

/** Local engine (staff). */
export function localPricer(cat: Catalog): Pricer {
  return { version: 0, run: (s, opt) => { try { return price(cat, s, { discount: opt?.discount ?? null }); } catch { return null; } } };
}

const BATCH = 120;
const CACHE_MAX = 1500;

export function PricerProvider({ cat, previewUrl, children }: { cat: Catalog; previewUrl?: string; children: ReactNode }) {
  const [version, setVersion] = useState(0);
  // key → result (null: the server could not price it)
  const cache = useRef(new Map<string, PriceResult | null>());
  const queue = useRef(new Map<string, { s: Selection; d: boolean }>());
  const inFlight = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pausedUntil = useRef(0);

  const flush = useCallback(async () => {
    timer.current = null;
    if (!previewUrl || !queue.current.size) return;
    const wait = pausedUntil.current - Date.now();
    if (wait > 0) { timer.current = setTimeout(() => void flush(), wait); return; }
    const batch = [...queue.current.entries()].slice(0, BATCH);
    for (const [k] of batch) { queue.current.delete(k); inFlight.current.add(k); }
    try {
      const res = await fetch(previewUrl, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: batch.map(([, v]) => v) }),
      });
      // refused (too many, or the session ended): wait before asking again, so re-renders never hammer the server
      if (!res.ok) pausedUntil.current = Date.now() + (res.status === 429 ? 30_000 : 5_000);
      else {
        const j = (await res.json()) as { results: (PriceResult | null)[] };
        if (cache.current.size > CACHE_MAX) cache.current.clear();
        batch.forEach(([k], i) => cache.current.set(k, j.results?.[i] ?? null));
        setVersion((v) => v + 1);
      }
    } catch { pausedUntil.current = Date.now() + 5_000; /* offline: tried again shortly */ }
    finally {
      for (const [k] of batch) inFlight.current.delete(k);
      if (queue.current.size && !timer.current) timer.current = setTimeout(() => void flush(), 0);
    }
  }, [previewUrl]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const value = useMemo<Pricer>(() => {
    if (!previewUrl) return localPricer(cat);
    return {
      version,
      run: (s, opt) => {
        const d = !!opt?.discount;
        const key = JSON.stringify([s, opt?.discount?.amount ?? 0]);
        if (cache.current.has(key)) return cache.current.get(key) ?? null;
        if (!inFlight.current.has(key) && !queue.current.has(key)) {
          queue.current.set(key, { s, d });
          if (!timer.current) timer.current = setTimeout(() => void flush(), 15);
        }
        return undefined;
      },
    };
  }, [cat, previewUrl, version, flush]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The pricer of the configurator around this component (the local engine when there is no provider). */
export function usePricer(cat: Catalog): Pricer {
  const p = useContext(Ctx);
  return useMemo(() => p ?? localPricer(cat), [p, cat]);
}
