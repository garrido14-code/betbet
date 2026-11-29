/** Type surface for the dev-only ranking seed, used by the Vite dev middleware. */

import type { SyncStore } from './api';

export function seedDevStore(store: SyncStore): Promise<void>;
