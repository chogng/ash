import { InputBox } from '../../../browser/ui/inputbox/inputbox.js';
import { Action } from '../../../common/actions.js';
import { DisposableStore } from '../../../common/lifecycle.js';
import { Lxicon } from '../../../common/lxicons.js';
import { lightColorTheme } from '../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { bindTestColorTheme } from '../../../../../../test/fixtures/browser/themeFixture.js';

const resources = new DisposableStore();
for (const options of [
	{ ariaLabel: 'Default' },
	{ ariaLabel: 'Disabled selection', selectOnFocus: false },
	{ ariaLabel: 'Select text', selectOnFocus: true },
	{ ariaLabel: 'Select number', selectOnFocus: true, type: 'number' as const },
	{ ariaLabel: 'Select multiline', selectOnFocus: true, flexibleHeight: true },
]) {
	const input = resources.add(new InputBox(document.body, { presentation: 'field', ...options }));
	if (options.flexibleHeight) {
		resources.add(input.onDidHeightChange(height => { input.element.dataset.contentHeight = String(height); }));
	}
	input.value = options.type === 'number' ? '100' : 'D4D4D4';
}
for (const variant of ['default', 'instructions'] as const) {
	for (const sizing of ['fixed', 'auto'] as const) {
		resources.add(new InputBox(document.body, {
			flexibleHeight: true, presentation: 'form', multiline: { variant, sizing }, ariaLabel: variant + ' ' + sizing,
		}));
	}
}
const validation = document.createElement('section');
validation.style.width = '240px';
document.body.append(validation);
resources.add(bindTestColorTheme(resources.add(new TestThemeService(lightColorTheme)), validation));
const previous = resources.add(new Action('previous', 'Previous'));
previous.icon = Lxicon.chevronLeft;
for (const options of [
	{ presentation: 'form', ariaLabel: 'With action', leadingActions: [previous] },
	{ presentation: 'search', ariaLabel: 'With icon', leadingIcon: Lxicon.search },
	{ presentation: 'compact', ariaLabel: 'Compact' },
] as const) {
	const field = resources.add(new InputBox(validation, options));
	field.showValidation('Unrecognized-' + 'token'.repeat(14));
}
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
document.body.dataset.ready = 'true';
