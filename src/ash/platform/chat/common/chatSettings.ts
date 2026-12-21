/** The UI host disables new built-in AI requests; backend permissions retain their own owner. */
export const ChatAIDisabledSettingId = 'chat.disableAIFeatures';

/** Keep the original welcome name key so existing profiles retain their preferred name. */
export const ChatPreferredNameSettingId = 'sessions.chat.experimental.welcomeName';

const preferredNameContext = 'ash.profile.preferredName';
const preferredNamePrefix = 'The user prefers to be addressed as ';

export function preferredNameInput(name: string) {
	return { type: 'context' as const, name: preferredNameContext, content: `${preferredNamePrefix}${JSON.stringify(name)}.` };
}

/** Distinguish profile data from user attachments, including files with the same name. */
export function isPreferredNameContext(item: { readonly name: string; readonly content: string; readonly sourceUrl?: string | null; }): boolean {
	return !item.sourceUrl && item.name === preferredNameContext && item.content.startsWith(preferredNamePrefix);
}
