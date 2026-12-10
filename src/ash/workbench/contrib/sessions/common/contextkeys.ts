import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

/** The conversation area is showing a new session, including while its draft is being edited. */
export const IsNewChatSessionContext = new RawContextKey<boolean>('sessions.isNewSession', false);
export const ChatInputSupportsBackgroundContext = new RawContextKey<boolean>('sessions.backgroundSendAvailable', false);

// Navigation history belongs to the Sessions service; these keys only expose it to action conditions.
export const CanGoBackContext = new RawContextKey<boolean>('sessionsCanGoBack', false);
export const CanGoForwardContext = new RawContextKey<boolean>('sessionsCanGoForward', false);
