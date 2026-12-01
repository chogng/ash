import { setIconResolver } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { SelectBox } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import { ActionListItemKind, type IActionListItem, type IActionListOptions } from '../../../browser/actionList.js';
import { TabbedActionListWidget } from '../../../browser/tabbedActionListWidget.js';
import { ActionWidgetService, IActionWidgetService } from '../../../browser/actionWidget.js';
import { ActionWidgetDropdown } from '../../../browser/actionWidgetDropdown.js';
import { MultiSelectDropdown, type IMultiSelectDropdownSection } from '../../../browser/multiSelectDropdown.js';
import { IConfigurationService } from '../../../../configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../configuration/common/inMemoryConfigurationService.js';
import { IContextViewService } from '../../../../contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../../contextview/browser/contextViewService.js';
import { InstantiationService } from '../../../../instantiation/common/instantiationService.js';
import { bindTestColorTheme } from '../../../../../../../test/fixtures/browser/themeFixture.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../../theme/common/colorTheme.js';
import type { ColorScheme } from '../../../../theme/common/theme.js';
import { getIconDefinition } from '../../../../theme/common/iconRegistry.js';
import { TestThemeService } from '../../../../theme/test/common/testThemeService.js';
import '../../../../../base/browser/ui/button/button.css';
import '../../../../../base/browser/ui/iconlabel/iconlabel.css';
import '../../../../../base/browser/ui/inputbox/inputbox.css';
import '../../../../../base/browser/ui/actionbar/actionbar.css';
import '../../../../../base/browser/ui/selectbox/selectbox.css';
import '../../../../../base/browser/ui/dropdown/dropdown.css';

declare global {
	interface Window {
		ashActionWidgetIntegration: {
			show(labels: string[], options?: IActionListOptions, description?: string): void;
			showTabs(): void;
			showSubmenu(): void;
			showToggle(): void;
			mountSelect(): void;
			mountDropdown(listOptions?: IActionListOptions): void;
			update(labels: string[]): void;
			showMulti(options?: { searchable?: boolean; sections?: readonly IMultiSelectDropdownSection[]; selectedIds?: readonly string[]; width?: number; contextViewLayer?: number; }): void;
			hideMulti(): void;
			theme(scheme: `${ColorScheme}`): void;
		};
	}
}

const resources = new DisposableStore();
const services = resources.add(new InstantiationService());
const trailingChecks = new URLSearchParams(location.search).has('trailingChecks');
services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(document.body, undefined, trailingChecks ? 'leading-with-trailing-check' : undefined)));
services.registerInstance(IConfigurationService, resources.add(new InMemoryConfigurationService()));
services.registerSingleton(IActionWidgetService, () => services.createInstance(ActionWidgetService));
const theme = resources.add(new TestThemeService(darkColorTheme));
resources.add(bindTestColorTheme(theme, document.body));
setIconResolver(document, getIconDefinition);
const widget = services.get(IActionWidgetService);
const source = document.querySelector<HTMLButtonElement>('#source')!;
const multi = resources.add(services.createInstance(MultiSelectDropdown));
resources.add(multi.onDidChangeSelection(ids => { document.querySelector('output')!.textContent = JSON.stringify(ids); }));
const delegate = {
	onSelect(label: string): void {
		document.querySelector('output')!.textContent = label;
		widget.hide(false);
	},
	onHide(): void { },
};
function createItems(labels: readonly string[]): IActionListItem<string>[] {
	return labels.map((label, index) => ({
		kind: ActionListItemKind.Action,
		item: label,
		label,
		checked: index === 0,
		group: { title: '', icon: Lxicon.unlimited },
	}));
}
window.ashActionWidgetIntegration = {
	showMulti(options = {}): void {
		multi.show({
			anchor: source, ariaLabel: 'Days',
			sections: [{ label: 'Weekdays', items: [
				{ id: 'mon', label: 'Monday', description: 'First weekday' },
				{ id: 'tue', label: 'Tuesday', disabled: true },
				{ id: 'wed', label: 'Wednesday' },
			] }, { label: 'Weekend', items: [{ id: 'sun', label: 'Sunday' }] }],
			selectedIds: ['mon'], ...options,
		});
	},
	hideMulti(): void { multi.hide(); },
	update(labels): void {
		widget.updateItems(createItems(labels));
	},
	mountDropdown(listOptions): void {
		resources.add(services.createInstance(ActionWidgetDropdown, document.body, {
			label: 'Choose action', ariaLabel: 'Choose action',
			listOptions,
			actions: [{ id: 'run', label: 'Run', enabled: true, checked: listOptions ? true : undefined, tooltip: 'Run the action', run: () => { document.querySelector('output')!.textContent = 'Run'; } }],
		}));
	},
	show(labels, options, description): void {
		source.focus();
		widget.show('integration', false, createItems(labels).map(item => ({ ...item, description })), delegate, source, options);
	},
	showSubmenu(): void {
		source.focus();
		widget.show('submenu', false, [{
			kind: ActionListItemKind.Action, label: 'Remote', submenu: createItems(['SSH', 'Ash Tunnel']),
		}], delegate, source);
	},
	showToggle(): void {
		let checked = false;
		const dropdown = resources.add(services.createInstance(ActionWidgetDropdown, document.body, {
			label: 'Workspace', ariaLabel: 'Workspace', actions: [], listOptions: { minWidth: 180, maxWidth: 180 },
		}));
		dropdown.showItems<never>({
			load: () => [{
				kind: ActionListItemKind.Action, label: 'New worktree',
				standaloneToggle: {
					label: 'New worktree',
					get checked() { return checked; },
					onChange: value => { checked = value; },
				},
			}],
			select: () => { throw new Error('A standalone toggle must not select a menu action'); },
		});
	},
	showTabs(): void {
		source.focus();
		const tabbed = resources.add(services.createInstance(TabbedActionListWidget));
		tabbed.show<string>({ user: 'tabs', anchor: source, delegate,
			tabs: [{ id: 'short', label: 'Short' }, { id: 'long', label: 'Long' }],
			initialTab: 'short',
			createActionList: tab => ({ items: createItems([tab === 'short' ? 'Run' : 'Run the selected action with a longer descriptive label']) }),
			openItemDetails: item => {
				tabbed.showDetails({ label: item.label, backLabel: 'Back', render: container => {
					container.textContent = `Details for ${item.label}`;
					return toDisposable(() => { container.textContent = ''; });
				} });
				return true;
			},
		});
	},
	mountSelect(): void {
		const select = resources.add(new SelectBox(document.body, {
			ariaLabel: 'Select mode',
			options: [
				{ value: 'alpha', label: 'Alpha' },
				{ value: 'unavailable', label: 'Unavailable', disabled: true },
				{ value: 'beta', label: 'Beta' },
			],
			contextViewProvider: services.get(IContextViewService),
		}));
		resources.add(select.onDidSelect(event => { document.querySelector('output')!.textContent = event.value; }));
	},
	theme(scheme): void {
		theme.setColorTheme({ light: lightColorTheme, dark: darkColorTheme, hcDark: highContrastDarkColorTheme, hcLight: highContrastLightColorTheme }[scheme]);
	},
};
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
