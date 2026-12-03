/**
 * The ticket a notification points at.
 *
 * A result push carries `/?bet=<id>` instead of the home page, so a tap lands on
 * the ticket it is talking about. The id is the app's own — random and opaque —
 * so anything that is not one is simply ignored, never navigated to.
 */

/** The longest id the wallet ever writes, with room to spare. */
const MAX_BET_ID = 80;

export function betIdFrom(search: string): string | null {
  const raw = new URLSearchParams(search).get('bet');
  if (!raw) return null;
  const id = raw.trim();
  if (id.length === 0 || id.length > MAX_BET_ID) return null;
  // Ids are letters, digits, dashes and dots (`m-<ts>-<rand>`, `<matchId>-<market>-…`).
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return null;
  return id;
}
