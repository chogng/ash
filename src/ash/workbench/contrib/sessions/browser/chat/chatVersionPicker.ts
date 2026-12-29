import { h } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { ChatConfiguration } from '../../../chat/common/constants.js';
import { type ChatVersionPane, ISessionsService } from '../sessionsService.js';
import { chatVersionGroups } from './chatVersions.js';

export const ChatHasVersions = new RawContextKey<boolean>('ashChatHasVersions', false);

export function chatVersionLabel(index: number): string {
	return localize('sessions.versions.number', 'Version {0}', index + 1);
}

/** Scope the response toolbar to its own conversation, including inactive panes. */
export class ChatVersionPicker extends Disposable {
	constructor(
		root: HTMLElement, pane: ChatVersionPane, shown: IObservable<boolean>,
		@ISessionsService view: ISessionsService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contexts: IContextKeyService,
	) {
		super();
		const enabled = observableConfigValue(ChatConfiguration.ShowVersionPicker, true, configuration);
		const hasVersions = ChatHasVersions.bindTo(contexts);
		const label = h(root.ownerDocument, 'div', { className: 'ash-chat-version-label' });
		root.prepend(label);
		this._register(toDisposable(() => label.remove()));
		this._register(autorun(reader => {
			const selection = shown.read(reader) ? pane.selection.read(reader) : undefined;
			const active = selection?.kind === 'session' ? selection.active : undefined;
			const versions = active && chatVersionGroups(active.session, reader).find(group =>
				group.versions.some(chat => chat.threadId === active.threadId))?.versions;
			const multiple = !!versions && versions.length > 1;
			hasVersions.set(multiple && enabled.read(reader));
			label.hidden = !multiple || view.panes.read(reader).length < 2;
			if (!label.hidden && versions) label.textContent = chatVersionLabel(versions.findIndex(chat => chat.threadId === active?.threadId));
		}));
	}
}
