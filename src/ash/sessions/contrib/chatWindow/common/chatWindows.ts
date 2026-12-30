import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

export const ChatWindowHasChatContext = new RawContextKey<boolean>('chatWindowHasChat', false);
export const ChatWindowHasUnsentComposerContext = new RawContextKey<boolean>('chatWindowHasUnsentComposer', false);
