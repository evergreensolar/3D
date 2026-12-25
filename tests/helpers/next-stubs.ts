// For tests of server modules that import "server-only" and next/headers (cookies): both replaced in the require
// cache before those modules are imported (dynamically, after calling this). The cookie jar is a plain Map.
import { createRequire } from "node:module";

export function stubNextServer(): Map<string, string> {
  const req = createRequire(import.meta.url);
  const stub = (id: string, exports: unknown) => {
    const p = req.resolve(id);
    req.cache[p] = { id: p, filename: p, loaded: true, exports } as never;
  };
  const jar = new Map<string, string>();
  stub("server-only", {});
  stub("next/headers", {
    cookies: async () => ({
      get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
      set: (n: string, v: string) => { jar.set(n, v); },
      delete: (n: string) => { jar.delete(n); },
    }),
    headers: async () => new Headers(),
  });
  return jar;
}
