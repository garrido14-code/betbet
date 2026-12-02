/**
 * The room: one conversation for the whole league.
 *
 * A message is one row in D1, so the screen polls instead of pushing: it asks
 * for what is newer than the newest message it already holds, and a room nobody
 * is writing in costs a single small read every few seconds.
 */

import { apiGet, apiPost } from './account';

export interface ChatMessage {
  id: string;
  nickname: string;
  body: string;
  at: number;
}

/** Same cap as the server, so the input stops before the request is refused. */
export const CHAT_MAX = 200;

/** The rolling window the server trims to: keep it in step with `CHAT_KEEP`. */
export const CHAT_KEEP = 200;

/**
 * One poll of the room.
 *
 * `count` asks for how deep the room is, which costs the server a walk of the
 * whole window — so the screen asks now and then rather than on every poll, and
 * `total` comes back null when it did not ask.
 */
export const loadChat = (since = 0, count = false) => {
  const query = new URLSearchParams();
  if (since > 0) query.set('since', String(since));
  if (count) query.set('count', '1');
  const search = query.toString();
  return apiGet<{ messages: ChatMessage[]; total: number | null; at: number }>(
    `/chat${search ? `?${search}` : ''}`,
  );
};

export const sendChat = (text: string) =>
  apiPost<{ message: ChatMessage; total: number }>('/chat', { text });

/**
 * The mark for the next poll.
 *
 * Only the messages themselves move it, never the timestamp of the answer: a
 * message written between the query and the reply has its own earlier `at`, and
 * moving the mark to "now" would step over it for good. An empty page therefore
 * leaves the mark where it was.
 */
export function nextSince(since: number, messages: ChatMessage[]): number {
  return messages.reduce((mark, message) => Math.max(mark, message.at), since);
}

/**
 * One row per message on screen.
 *
 * A poll and a send can both bring the same message — the answer to a poll that
 * left before the send lands after it — so the id decides, never the arrival.
 * The result is ordered by time and keeps only the newest `keep`.
 */
export function mergeMessages(
  current: ChatMessage[],
  incoming: ChatMessage[],
  keep = 60,
): ChatMessage[] {
  const seen = new Set(current.map((message) => message.id));
  const merged = [...current];
  for (const message of incoming) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    merged.push(message);
  }
  merged.sort((a, b) => a.at - b.at);
  return merged.slice(-keep);
}
