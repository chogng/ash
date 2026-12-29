import { Button } from '../../../../base/browser/ui/button/button.js';
import { Badge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Checkbox, Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultCountBadgeStyles, defaultInputBoxStyles, defaultSelectBoxStyles, defaultToggleStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { SessionsSearchBox } from '../../../contrib/sessions/browser/ui/sessionsSearchBox.js';
import { definePlayground, defineThemedFixtureGroup } from './fixtureUtils.js';

const ui = 'src/ash/base/browser/ui/';

const actions = defineThemedFixtureGroup({ path: 'actions/' }, {
	Button: definePlayground({
		source: ui + 'button/button.ts',
		description: 'Trigger a single action. Reserve primary for the main action and danger for destructive changes.',
		keyboard: 'Tab moves focus. Enter or Space activates the button. Icon-only buttons keep the label as their accessible name.',
		controls: {
			presentation: ['primary', 'secondary', 'quiet', 'danger'],
			size: ['standard', 'small'],
			content: ['Text and icon', 'Text', 'Icon only'],
			disabled: false,
			busy: false,
		},
		create: ({ presentation, size, content, disabled, busy }) => {
			const label = presentation === 'danger' ? 'Delete' : 'New session';
			const icon = content === 'Text' ? undefined : presentation === 'danger' ? 'trash' : 'add';
			const iconOnly = content === 'Icon only';
			return {
				example: `store.add(new Button(container, {
	...defaultButtonStyles,
	label: '${label}',${icon ? `\n\ticon: Lxicon.${icon},` : ''}${iconOnly ? '\n\ticonOnly: true,' : ''}
	presentation: '${presentation}',
	size: '${size}',${disabled ? '\n\tenabled: false,' : ''}${busy ? '\n\tbusy: true,' : ''}
}));`,
				mount: ({ container, disposableStore }) => {
					disposableStore.add(new Button(container, {
						...defaultButtonStyles, label, icon: icon && Lxicon[icon], iconOnly, presentation, size, enabled: !disabled, busy,
					}));
				},
			};
		},
	}),
});

function toggle(kind: 'Checkbox' | 'Switch') {
	const Widget = kind === 'Checkbox' ? Checkbox : Switch;
	const label = kind === 'Checkbox' ? 'Include archived sessions' : 'Show notifications';
	const styles = kind === 'Checkbox' ? defaultCheckboxStyles : defaultToggleStyles;
	return definePlayground({
		source: ui + 'toggle/toggle.ts',
		description: kind === 'Checkbox' ? 'Include or exclude an option in a form.' : 'Turn a setting on or off immediately.',
		keyboard: 'Space toggles the focused control. The checked parameter sets the initial value.',
		controls: { checked: true, disabled: false, busy: false },
		create: ({ checked, disabled, busy }) => ({
			example: `store.add(new ${kind}(container, {
	...default${kind === 'Checkbox' ? 'Checkbox' : 'Toggle'}Styles,
	label: '${label}',
	checked: ${checked},
	enabled: ${!disabled},
	busy: ${busy},
}));`,
			mount: ({ container, disposableStore }) => {
				disposableStore.add(new Widget(container, { ...styles, label, checked, enabled: !disabled, busy }));
			},
		}),
	});
}

const forms = defineThemedFixtureGroup({ path: 'forms/' }, {
	Checkbox: toggle('Checkbox'),
	Switch: toggle('Switch'),
	InputBox: definePlayground({
		source: ui + 'inputbox/inputbox.ts',
		description: 'Collect a single line of text. Read-only fields remain selectable.',
		keyboard: 'Tab focuses the field. A disabled field is skipped in the tab order.',
		controls: { presentation: ['field', 'form', 'compact', 'inline', 'inline-action', 'default'], state: ['Editable', 'Read only', 'Disabled'], content: ['Default', 'Long text', 'Empty'] },
		create: ({ presentation, state, content }) => {
			const value = content === 'Long text' ? 'Workspace for reviewing changes across multiple repositories and branches' : content === 'Empty' ? '' : 'Workspace';
			const readOnly = state === 'Read only';
			const enabled = state !== 'Disabled';
			const withAction = presentation === 'inline-action';
			const tooltip = withAction ? 'Project name' : undefined;
			return {
				example: `const input = store.add(new InputBox(container, {
	inputBoxStyles: defaultInputBoxStyles,
	ariaLabel: 'Project name',${tooltip ? `\n\ttooltip: '${tooltip}',` : ''}
	presentation: '${presentation}',
	readOnly: ${readOnly},
	enabled: ${enabled},
}));
input.value = '${value}';${withAction ? `
input.setActions([{
	id: 'clear', label: 'Clear name', tooltip: 'Clear name', icon: Lxicon.close,
	enabled: ${enabled && !readOnly}, run: () => { input.value = ''; input.focus(); },
}]);` : ''}`,
				mount: ({ container, disposableStore }) => {
					const input = disposableStore.add(new InputBox(container, {
						inputBoxStyles: defaultInputBoxStyles, ariaLabel: 'Project name', tooltip, presentation, readOnly, enabled,
					}));
					input.value = value;
					if (withAction) input.setActions([{
						id: 'clear', label: 'Clear name', tooltip: 'Clear name', icon: Lxicon.close,
						enabled: enabled && !readOnly, run: () => { input.value = ''; input.focus(); },
					}]);
				},
			};
		},
	}),
	SearchBox: definePlayground({
		source: 'src/ash/workbench/contrib/sessions/browser/ui/sessionsSearchBox.ts',
		description: 'Use SessionsSearchBox for a persistent search field, an embedded filter or an expanded toolbar search.',
		keyboard: 'Tab focuses the search field. The placeholder and accessible name share the same label by default.',
		controls: { variant: ['standalone', 'embedded', 'expandable'], disabled: false, readOnly: false },
		create: ({ variant, disabled, readOnly }) => ({
			example: `store.add(new SessionsSearchBox(container, 'Search sessions', {
	variant: '${variant}',
	enabled: ${!disabled},
	readOnly: ${readOnly},
}));`,
			mount: ({ container, disposableStore }) => {
				disposableStore.add(new SessionsSearchBox(container, 'Search sessions', { variant, enabled: !disabled, readOnly }));
			},
		}),
	}),
	SelectBox: definePlayground({
		source: ui + 'selectbox/selectbox.ts',
		description: 'Pick one item from a compact list of choices.',
		keyboard: 'Open the list with Enter. Arrow keys move past unavailable options. Escape closes the list.',
		controls: { presentation: ['field', 'default', 'quiet'], compactIndicator: false, disabled: false },
		create: ({ presentation, compactIndicator, disabled }) => {
			const options = [
				{ value: 'local', label: 'Local workspace' },
				{ value: 'cloud', label: 'Cloud', disabled: true },
				{ value: 'worktree', label: 'New worktree' },
			];
			return {
				example: `store.add(new SelectBox(container, {
	ariaLabel: 'Environment',
	presentation: '${presentation}',
	compactIndicator: ${compactIndicator},
	enabled: ${!disabled},
	options: [
${options.map(option => '\t\t' + JSON.stringify(option) + ',').join('\n')}
	],
}, defaultSelectBoxStyles));`,
				mount: ({ container, disposableStore }) => {
					disposableStore.add(new SelectBox(container, { ariaLabel: 'Environment', presentation, compactIndicator, enabled: !disabled, options }, defaultSelectBoxStyles));
				},
			};
		},
	}),
});

const navigation = defineThemedFixtureGroup({ path: 'navigation/' }, {
	SegmentedControl: definePlayground({
		source: ui + 'segmentedControl/segmentedControl.ts',
		description: 'Switch between related views. The host commits a selection after activation.',
		keyboard: 'Arrow keys move focus. Enter or Space selects the focused view.',
		controls: { sizing: ['equal', 'content'], selectedId: ['all', 'active', 'archived'], disabled: false, busy: false },
		create: ({ sizing, selectedId, disabled, busy }) => {
			const items = [{ id: 'all', label: 'All' }, { id: 'active', label: 'Active' }, { id: 'archived', label: 'Archived' }];
			return {
				example: `const views: SegmentedControl<string> = store.add(new SegmentedControl<string>(container, {
	ariaLabel: 'Sessions',
	items: [
${items.map(item => '\t\t' + JSON.stringify(item) + ',').join('\n')}
	],
	sizing: '${sizing}',
	selectedId: '${selectedId}',
	enabled: ${!disabled},
	busy: ${busy},
	onActivate: id => views.setSelection(id),
}));`,
				mount: ({ container, disposableStore }) => {
					const views: SegmentedControl<string> = disposableStore.add(new SegmentedControl<string>(container, {
						ariaLabel: 'Sessions', items, sizing, selectedId, enabled: !disabled, busy, onActivate: id => views.setSelection(id),
					}));
				},
			};
		},
	}),
});

const display = defineThemedFixtureGroup({ path: 'display/' }, {
	Badge: definePlayground({
		source: ui + 'countBadge/countBadge.ts',
		description: 'Show a short, non-interactive status alongside a label.',
		controls: { presentation: ['default', 'accent', 'outlined'], size: ['default', 'small'] },
		create: ({ presentation, size }) => ({
			example: `store.add(new Badge(container, 'Preview', {
	presentation: '${presentation}',
	size: '${size}',
}, defaultCountBadgeStyles));`,
			mount: ({ container, disposableStore }) => {
				disposableStore.add(new Badge(container, 'Preview', { presentation, size }, defaultCountBadgeStyles));
			},
		}),
	}),
});

export default [...actions, ...forms, ...navigation, ...display];
