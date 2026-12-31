import { defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles } from '../../../../theme/browser/defaultStyles.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { TestQuickInputService } from '../../../../quickinput/test/browser/testQuickInputService.js';
import { ContextView, ContextViewFocusRestore } from '../../../../../base/browser/ui/contextview/contextview.js';
import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ContextViewService } from '../../../browser/contextViewService.js';

const resources = new DisposableStore();
const container = document.querySelector('main')!;
const overlays = resources.add(new ContextViewService(container));
const inside = h(document, 'button', {}, 'Inside overlay');
const dialog = resources.add(new Dialog(container, 'Modal', [], { buttonStyles: defaultButtonStyles, checkboxStyles: defaultCheckboxStyles, inputBoxStyles: defaultInputBoxStyles, dialogStyles: defaultDialogStyles, disableDefaultAction: true, renderBody: body => body.append(inside) }));
let count = 0;
const quickInput = resources.add(new TestQuickInputService({ container }));
const nested = resources.add(new ContextView(container));
resources.add(addDisposableListener(inside, 'contextmenu', event => {
	event.preventDefault();
	const trigger = h(document, 'button', {}, 'Submenu');
	overlays.show({
		anchor: { left: event.clientX, top: event.clientY, width: 0, height: 0 },
		content: trigger, presentation: 'menu',
		focusRestore: ContextViewFocusRestore.Previous,
	});
	trigger.focus();
	trigger.onclick = () => {
		const item = h(document, 'button', {}, 'Nested action');
		nested.show({ anchor: trigger, content: item, presentation: 'menu', focusRestore: ContextViewFocusRestore.Previous });
		item.focus();
	};
}));
resources.add(addDisposableListener(inside, 'keydown', event => {
	if (event.key !== 'F2') return;
	const picker = resources.add(quickInput.createQuickPick());
	picker.anchor = inside;
	picker.items = [{ label: 'Pick one' }];
	picker.show();
}));

for (const anchor of [inside, document.querySelector<HTMLButtonElement>('#outside')!]) {
	resources.add(addDisposableListener(anchor, 'click', () => {
		const action = h(document, 'button', {}, 'Overlay action');
		action.onclick = () => {
			document.querySelector('output')!.textContent = String(++count);
			overlays.hide();
		};
		overlays.show({ anchor, content: action, focusRestore: ContextViewFocusRestore.Previous });
		action.focus();
	}));
}
const owner = h(document, 'div');
const trigger = h(document, 'button', {}, 'Open hosted view');
owner.append(trigger);
container.append(owner);
resources.add(addDisposableListener(owner, 'keydown', event => {
	if (event.key === 'k') document.querySelector('output')!.textContent = 'owner';
}));
resources.add(addDisposableListener(trigger, 'click', event => {
	const action = h(document, 'button', {}, 'Hosted action');
	overlays.showContextView({
		getAnchor: () => trigger,
		hostAsPopover: event.shiftKey ? 'allow-keybindings' : true,
		render: host => {
			host.append(action);
			return addDisposableListener(action, 'click', () => overlays.hideContextView());
		},
		focus: () => action.focus(),
	}, owner, true);
}));
resources.add(addDisposableListener(document.querySelector('#open')!, 'click', () => { void dialog.show(); }));
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
