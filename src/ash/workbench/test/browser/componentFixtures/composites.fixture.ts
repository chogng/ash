import { menuHost } from './fixtureServices.js';
import { h } from '../../../../base/browser/dom.js';
import { BreadcrumbsItem, BreadcrumbsWidget } from '../../../../base/browser/ui/breadcrumbs/breadcrumbsWidget.js';
import { Button, ButtonWithDropdown } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Dropdown } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { List } from '../../../../base/browser/ui/list/listWidget.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { ToolBar } from '../../../../base/browser/ui/toolbar/toolbar.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { defaultBreadcrumbsWidgetStyles, defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles, defaultListStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { defineComponentFixture, definePlayground, defineThemedFixtureGroup } from './fixtureUtils.js';

const ui = 'src/ash/base/browser/ui/';

function report(container: HTMLElement) {
	const result = h(container.ownerDocument, 'output');
	result.style.display = 'block';
	container.append(result);
	return (label: string) => { result.value = label; };
}

const actions = defineThemedFixtureGroup({ path: 'actions/' }, {
	ButtonWithDropdown: defineComponentFixture({
		source: ui + 'button/button.ts',
		description: 'A primary action and related alternatives share a split button. Actions only update the preview.',
		keyboard: 'Focus the arrow button and press ArrowDown to open the menu. Escape returns focus to the trigger.',
		render: ({ container, disposableStore: store }) => {
			const show = report(container);
			store.add(new ButtonWithDropdown(container, {
				...defaultButtonStyles, label: 'Run tests', presentation: 'primary', icon: Lxicon.play,
				contextMenuProvider: menuHost(store, container), addPrimaryActionToDropdown: false,
				actions: ['Run selected tests', 'Run all tests'].map(label => ({ id: label, label, tooltip: '', enabled: true, run: () => show(label) })),
				onClick: () => show('Run tests'),
			}));
			return [container];
		},
	}),
	ToolBar: defineComponentFixture({
		source: ui + 'toolbar/toolbar.ts',
		description: 'Primary actions stay on the toolbar. Additional commands open in the overflow menu.',
		keyboard: 'Use arrow keys to move between actions. Enter runs the focused command.',
		render: ({ container, disposableStore: store }) => {
			const show = report(container);
			const toolbar = store.add(new ToolBar(container, {
				ariaLabel: 'Project actions', contextMenuProvider: menuHost(store, container), buttonStyles: defaultButtonStyles,
			}));
			const action = (label: string, icon: typeof Lxicon.add) => ({ id: label, label, icon, tooltip: label, enabled: true, run: () => show(label) });
			toolbar.setActions([action('New file', Lxicon.newFile), action('Refresh', Lxicon.refresh)], [action('Settings', Lxicon.settings)]);
			return [container];
		},
	}),
});

const forms = defineThemedFixtureGroup({ path: 'forms/' }, {
	Textarea: definePlayground({
		source: ui + 'inputbox/inputbox.ts', description: 'A multiline InputBox can grow as text wraps or keep a fixed height.',
		keyboard: 'Enter inserts a line break. Tab leaves the field.',
		controls: { sizing: ['auto', 'fixed'], readOnly: false, disabled: false },
		create: ({ sizing, readOnly, disabled }) => ({
			example: `store.add(new InputBox(container, {
	inputBoxStyles: defaultInputBoxStyles,
	ariaLabel: 'Instructions',
	presentation: 'form',
	enabled: ${!disabled},
	flexibleHeight: true,
	multiline: { sizing: '${sizing}' },
	readOnly: ${readOnly},
}));`,
			mount: ({ container, disposableStore }) => {
				const input = disposableStore.add(new InputBox(container, {
					inputBoxStyles: defaultInputBoxStyles, ariaLabel: 'Instructions', presentation: 'form', enabled: !disabled,
					flexibleHeight: true, multiline: { sizing }, readOnly,
				}));
				input.value = 'Review the changes.\nRun the affected tests.';
			},
		}),
	}),
	RadioGroup: defineComponentFixture({
		description: 'Native radio buttons share a fieldset, a legend and one selection.',
		keyboard: 'Use the arrow keys to move the selection. Tab exits the group.',
		render: ({ container }) => {
			const document = container.ownerDocument;
			const fieldset = h(document, 'fieldset', {}, h(document, 'legend', 'Execution target'));
			for (const label of ['Local', 'Worktree', 'Remote']) {
				const input = h(document, 'input', { properties: { type: 'radio', name: 'target', value: label, checked: label === 'Local' } });
				fieldset.append(h(document, 'label', {}, input, label));
			}
			container.append(fieldset);
			return [container];
		},
	}),
});

class Crumb extends BreadcrumbsItem {
	constructor(readonly name: string) { super(); }
	equals(other: BreadcrumbsItem): boolean { return other instanceof Crumb && this.name === other.name; }
	render(container: HTMLElement): void { container.textContent = this.name; }
	dispose(): void { }
}

const navigation = defineThemedFixtureGroup({ path: 'navigation/' }, {
	Breadcrumbs: defineComponentFixture({
		source: ui + 'breadcrumbs/breadcrumbsWidget.ts', description: 'Select a segment to inspect the selected path.',
		render: ({ container, disposableStore: store }) => {
			const host = h(container.ownerDocument, 'div');
			host.style.height = '28px';
			container.append(host);
			const crumbs = store.add(new BreadcrumbsWidget(host, 3, undefined, Lxicon.chevronRight, defaultBreadcrumbsWidgetStyles));
			const path = ['src', 'ui', 'button.ts'].map(name => new Crumb(name));
			crumbs.setItems(path);
			const show = report(container);
			store.add(crumbs.onDidSelectItem(({ item }) => {
				if (item instanceof Crumb) show(path.slice(0, path.indexOf(item) + 1).map(part => part.name).join('/'));
			}));
			return [container];
		},
	}),
	TabList: defineComponentFixture({
		source: ui + 'tablist/tabList.ts', description: 'A manually activated tab list owns focus while its host owns the selected panel.',
		keyboard: 'Arrow keys move focus. Enter or Space switches panels.',
		render: ({ container, disposableStore: store }) => {
			const panels = ['Overview', 'Changes', 'Checks'].map(label => ({
				id: label, value: label, label, tabId: 'tab-' + label, panelId: 'panel-' + label,
			}));
			const tabs = store.add(new TabList<string>(container, { ariaLabel: 'Review', presentation: 'underline', onActivate: select }));
			const elements = panels.map(tab => {
				const panel = h(container.ownerDocument, 'p', { attributes: { role: 'tabpanel', id: tab.panelId, 'aria-labelledby': tab.tabId } }, tab.label + ' panel');
				container.append(panel);
				return panel;
			});
			function select(id: string): void {
				tabs.setTabs(panels, id);
				for (const panel of elements) panel.hidden = panel.id !== 'panel-' + id;
			}
			select(panels[0].id);
			return [container];
		},
	}),
});

const overlays = defineThemedFixtureGroup({ path: 'overlays/' }, {
	Dialog: defineComponentFixture({
		source: ui + 'dialog/dialog.ts', description: 'Open a confirmation dialog and return the choice to the host.',
		keyboard: 'Escape cancels. Tab cycles between actions while the dialog is open.',
		render: ({ container, disposableStore: store }) => {
			const show = report(container);
			const trigger = store.add(new Button(container, { ...defaultButtonStyles, label: 'Open dialog', presentation: 'secondary' }));
			store.add(trigger.onDidClick(async () => {
				const dialog = store.add(new Dialog(container, 'Archive session?', ['Archive', 'Cancel'], {
					cancelId: 1, type: 'question', detail: 'The session stays available in the archive.',
					buttonStyles: defaultButtonStyles, checkboxStyles: defaultCheckboxStyles, inputBoxStyles: defaultInputBoxStyles, dialogStyles: defaultDialogStyles,
				}));
				try {
					const result = await dialog.show();
					show(result.button === 0 ? 'Archived' : 'Cancelled');
				} finally {
					store.delete(dialog);
					dialog.dispose();
					trigger.element.focus();
				}
			}));
			return [container];
		},
	}),
	Popover: defineComponentFixture({
		source: ui + 'dropdown/dropdown.ts', description: 'Dropdown mounts its anchored content on demand.',
		keyboard: 'Enter opens the details. Escape closes them.',
		render: ({ container, disposableStore }) => {
			disposableStore.add(new Dropdown(container, {
				label: 'Build details', content: () => h(container.ownerDocument, 'p', '12 tests passed in 4 seconds.'),
			}));
			return [container];
		},
	}),
	Tooltip: defineComponentFixture({
		source: ui + 'hover/hoverDelegate.ts', description: 'Hover over an icon button to inspect the browser title fallback. Its label is also accessible without hovering.',
		render: ({ container, disposableStore }) => {
			disposableStore.add(new Button(container, {
				...defaultButtonStyles, label: 'Refresh', icon: Lxicon.refresh, iconOnly: true, title: 'Refresh project files',
			}));
			return [container];
		},
	}),
});

const layout = defineThemedFixtureGroup({ path: 'layout/' }, {
	VirtualList: defineComponentFixture({
		source: ui + 'list/listWidget.ts', description: 'A managed scroll area with 1,000 selectable rows. Only the viewport and its buffer need row elements.',
		keyboard: 'Use Home and End to jump between the first and last row.',
		render: ({ container, disposableStore }) => {
			const host = h(container.ownerDocument, 'div');
			host.style.height = '176px';
			container.append(host);
			const list = disposableStore.add(new List<number>(host, {
				ariaLabel: 'Files', styles: defaultListStyles, domFocusable: true, scrolling: 'managed', getHeight: () => 22,
				renderItem: index => h(container.ownerDocument, 'span', 'File ' + index),
			}));
			list.splice(0, 0, Array.from({ length: 1000 }, (_, i) => i + 1));
			list.layout(176);
			list.setSelection([0]);
			return [container];
		},
	}),
});

export default [...actions, ...forms, ...navigation, ...overlays, ...layout];
