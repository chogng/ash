export const SESSIONS_COMPACT_INPUT_HEIGHT = Object.freeze({ minimum: 0, maximum: 240 });

export const CHAT_HISTORY_PAGE_TURNS = 20;
// A full page of plain prompt/reply pairs should mount only the rows near the viewport.
export const CHAT_HISTORY_VIRTUALIZE_FROM = 2 * CHAT_HISTORY_PAGE_TURNS;
