import { h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import type { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { chatDebugSettingsId } from '../../common/chatDebug.js';
import type { AgentTrace } from '../../common/chatDebugEvents.js';

/** Only a live backend can report that recording is currently off. Imported traces are immutable. */
export function renderMissingRequestBody(
	container: HTMLElement, owner: DisposableStore, instantiation: IInstantiationService,
	trace: AgentTrace, liveSessionId: string | undefined, fallback: string,
): void {
	if (!liveSessionId || trace.diagnostics?.recordingStatus !== 'disabled') {
		container.append(h(container.ownerDocument, 'p', fallback));
		return;
	}
	container.append(h(container.ownerDocument, 'p', localize('chatDebug.recordingDisabled', 'Detailed recording is off. It can only capture future model requests and responses.')));
	owner.add(new Button(container, {
		...defaultButtonStyles, presentation: 'secondary', label: localize('chatDebug.openSetting', 'Enable in Settings'),
		onClick: () => {
			// The Agent Window's Agent Debug Logs page lists conversations.
			const preferences = instantiation.invokeFunction(accessor => accessor.get(IPreferencesService));
			void preferences.openUserSettings({ section: chatDebugSettingsId, jsonEditor: false }).catch(onUnexpectedError);
		},
	}));
}
