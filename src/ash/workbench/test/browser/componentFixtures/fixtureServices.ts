import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import { ContextMenuHandler } from '../../../../platform/contextview/browser/contextMenuHandler.js';
import { ContextViewService } from '../../../../platform/contextview/browser/contextViewService.js';
import { TestNotificationService } from '../../../services/notification/test/common/testNotificationService.js';
import type { IOpenerService } from '../../../../platform/opener/common/opener.js';

// Preview links must never delegate to the desktop shell or navigate the frame.
export const isolatedOpener: IOpenerService = {
	_serviceBrand: undefined,
	registerOpener: () => Disposable.None,
	registerValidator: () => Disposable.None,
	registerExternalUriResolver: () => Disposable.None,
	setDefaultExternalOpener() { },
	registerExternalOpener: () => Disposable.None,
	open: async () => false,
	resolveExternalUri: async () => { throw new Error('Cannot resolve external links in a fixture'); },
};

export function menuHost(store: DisposableStore, container: HTMLElement) {
	return store.add(new ContextMenuHandler(store.add(new ContextViewService(container.ownerDocument.body)), {
		_serviceBrand: undefined,
		inChordMode: false, onDidUpdateKeybindings: Event.None,
		getKeybindings: () => [], enableKeybindingHoldMode: () => undefined, registerSchemaContribution: () => Disposable.None,
		resolveKeybinding() { throw new Error('No keybinding in this fixture'); },
		resolveUserBinding: () => undefined, lookupKeybindings: () => [], lookupKeybinding: () => undefined,
	}, store.add(new TestNotificationService()), NullTelemetryService));
}
