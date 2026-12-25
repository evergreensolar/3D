// Import first in a test file (before any server module): replaces "server-only" and next/headers (see next-stubs.ts).
import { stubNextServer } from "./next-stubs";

export const cookieJar = stubNextServer();
