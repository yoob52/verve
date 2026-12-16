import type { ShareMeta } from "./store.js";

/** Who a request acts as: the admin (any VERVE_API_TOKEN) or a user created by the admin. */
export interface Principal {
  admin: boolean;
  /** Set for users; their shares get this owner. */
  user?: string;
}

/** The admin reaches every share; a user only their own. */
export function canAccess(principal: Principal, meta: ShareMeta): boolean {
  return principal.admin || (principal.user !== undefined && meta.owner === principal.user);
}
