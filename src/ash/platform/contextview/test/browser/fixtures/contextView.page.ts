import { defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles } from '../../../../theme/browser/defaultStyles.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { TestQuickInputService } from '../../../../quickinput/test/browser/testQuickInputService.js';
import { ContextView, ContextViewFocusRestore } from '../../../../../base/browser/ui/contextview/contextview.js';
import { Dialog } from '../../../../../base/browser/ui/dialog/dialog.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { BrowserContextViewService } from '../../../browser/contextViewService.js';

const resources = new DisposableStore();
const container = document.querySelector('main')!;
const overlays = resources.add(new BrowserContextViewService(container));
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
		content: trigger, presentation: 'menu', blockOutsidePointer: true,
		isTargetWithin: target => nested.contains(target),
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
resources.add(addDisposableListener(document.querySelector('#open')!, 'click', () => { void dialog.show(); }));
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
