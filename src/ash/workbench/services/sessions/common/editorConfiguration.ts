import { localize } from '../../../../nls.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, SESSIONS_DIFF_VIEW_MODE, SESSIONS_EDITOR_WORD_WRAP_SETTING } from '../../editor/common/diffEditorOptionsService.js';

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

const viewModes = ['automatic', 'inline', 'sideBySide'] as const;
configurationRegistry.registerConfiguration<string>({
	key: SESSIONS_DIFF_VIEW_MODE,
	defaultValue: 'automatic',
	schema: { type: 'string', enum: [...viewModes] },
	parse(value: unknown) {
		const mode = viewModes.find(mode => mode === value);
		if (mode) return mode;
		throw new TypeError(localize({ bundle: 'ash.workbench', key: 'sessions.editor.invalidPreference' }, 'Invalid editor preference.'));
	},
	setting: {
		included: false,
		valueType: 'select',
		get title() { return localize({ bundle: 'ash.workbench', key: 'sessions.editor.diffViewMode' }, 'Diff View'); },
		get description() { return localize({ bundle: 'ash.workbench', key: 'sessions.editor.diffViewMode.description' }, 'Choose how comparisons are displayed in the Agents Window.'); },
		get options() {
			const labels = {
				automatic: localize({ bundle: 'ash.workbench', key: 'diffView.automatic' }, 'Automatic'),
				inline: localize({ bundle: 'ash.workbench', key: 'diffView.inline' }, 'Inline'),
				sideBySide: localize({ bundle: 'ash.workbench', key: 'diffView.sideBySide' }, 'Side by Side'),
			};
			return viewModes.map(value => ({ value, label: labels[value] }));
		},
	},
});

function registerWordWrap(key: string, title: () => string, description: () => string): void {
	configurationRegistry.registerConfiguration<boolean | 'inherit'>({
		key,
		defaultValue: false,
		schema: { enum: [true, false, 'on', 'off', 'inherit'] },
		parse(value: unknown) {
			if (typeof value === 'boolean' || value === 'inherit') return value;
			if (value === 'on' || value === 'off') return value === 'on';
			throw new TypeError(localize({ bundle: 'ash.workbench', key: 'sessions.editor.invalidPreference' }, 'Invalid editor preference.'));
		},
		setting: {
			included: false,
			valueType: 'select',
			get options() {
				return [
					{ value: false, label: localize('editor.wordWrap.off', 'Off') },
					{ value: true, label: localize('editor.wordWrap.on', 'Viewport') },
					{ value: 'inherit' as const, label: localize('sessions.editor.wordWrap.inherit', 'Inherit') },
				];
			},
			get title() { return title(); },
			get description() { return description(); },
		},
	});
}

registerWordWrap(SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING,
	() => localize({ bundle: 'ash.workbench', key: 'sessions.editor.diffWordWrap' }, 'Diff Word Wrap'),
	() => localize({ bundle: 'ash.workbench', key: 'sessions.editor.diffWordWrap.description' }, 'Control line wrapping in Agents Window comparisons.'));
registerWordWrap(SESSIONS_EDITOR_WORD_WRAP_SETTING,
	() => localize({ bundle: 'ash.workbench', key: 'sessions.editor.wordWrap' }, 'Editor Word Wrap'),
	() => localize({ bundle: 'ash.workbench', key: 'sessions.editor.wordWrap.description' }, 'Control line wrapping in Agents Window file editors.'));

function registerDiffOverride(key: string): string {
	return configurationRegistry.registerConfiguration<boolean | null>({
		key,
		defaultValue: null,
		parse(value) {
			if (value === null || typeof value === 'boolean') return value;
			throw new TypeError(localize({ bundle: 'ash.workbench', key: 'sessions.editor.invalidPreference' }, 'Invalid editor preference.'));
		},
	});
}

export const SESSIONS_DIFF_IGNORE_WHITESPACE = registerDiffOverride('sessions.diffEditor.ignoreTrimWhitespace');
export const SESSIONS_DIFF_HIGHLIGHT_WORDS = registerDiffOverride('sessions.diffEditor.showInlineChanges');
