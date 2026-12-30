import type { IEditorOptions } from '../../../../editor/common/config/editorOptions.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { IDocumentDiffProviderOptions } from '../../../../editor/common/diff/documentDiffProvider.js';

export type EditorAutoSaveMode = 'off' | 'afterDelay' | 'onFocusChange' | 'onWindowChange';
export type EditorTabsMode = 'multiple' | 'single' | 'none';
export type EditorLabelFormat = 'default' | 'short' | 'medium' | 'long';
export type EditorTabSizing = 'fit' | 'shrink' | 'fixed';
export type EditorTitleScrollbarSizing = 'default' | 'large';
export type EditorTitleScrollbarVisibility = 'auto' | 'visible' | 'hidden';
type EditorTitleScrollbarPosition = 'auto' | 'top' | 'bottom';

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

export type EditorAssociations = Readonly<Record<string, string>>;

export const EditorAssociationsConfiguration = configurationRegistry.registerConfiguration<EditorAssociations>({
	key: 'workbench.editorAssociations',
	defaultValue: {},
	parse: parseEditorAssociations,
});

export const DiffEditorAssociationsConfiguration = configurationRegistry.registerConfiguration<EditorAssociations>({
	key: 'workbench.diffEditorAssociations',
	defaultValue: {},
	parse: parseEditorAssociations,
});

export function parseEditorAssociations(value: unknown): EditorAssociations {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Editor associations must map file patterns to editor IDs');
	const result: Record<string, string> = {};
	for (const [pattern, editorId] of Object.entries(value)) {
		if (!pattern || typeof editorId !== 'string' || !editorId) throw new TypeError('Editor associations require non-empty patterns and editor IDs');
		result[pattern] = editorId;
	}
	return result;
}

export const EditorCustomLabelsEnabledConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.customLabels.enabled',
	scope: ConfigurationScope.WINDOW,
	defaultValue: true,
	schema: { type: 'boolean' },
	parse(value) {
		if (typeof value !== 'boolean') throw new TypeError('Custom editor labels must be enabled or disabled');
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('workbench.editor.customLabels.enabled.title', 'Workbench › Editor: Custom Labels'); },
		get description() { return localize('workbench.editor.customLabels.enabled.description', 'Use custom labels for files that match a configured pattern.'); },
	},
});

export const EditorCustomLabelsPatternsConfiguration = configurationRegistry.registerConfiguration<Record<string, string>>({
	key: 'workbench.editor.customLabels.patterns',
	scope: ConfigurationScope.WINDOW,
	defaultValue: {},
	schema: { type: 'object', additionalProperties: { type: 'string' } },
	parse(value) {
		if (typeof value !== 'object' || !value || Array.isArray(value) || !Object.values(value).every(template => typeof template === 'string')) {
			throw new TypeError('Custom editor labels must map file patterns to label templates');
		}
		return { ...value } as Record<string, string>;
	},
	setting: {
		valueType: 'stringMap',
		get title() { return localize('workbench.editor.customLabels.patterns.title', 'Workbench › Editor: Custom Label Patterns'); },
		get description() { return localize('workbench.editor.customLabels.patterns.description', 'Match an absolute path or a path starting with the workspace folder name. Use ${dirname}, ${filename} and ${extname} in the label. For example, **/index.ts can use ${dirname}/${filename}.${extname}.'); },
		get keyLabel() { return localize('workbench.editor.customLabels.pattern', 'File pattern'); },
		get valueLabel() { return localize('workbench.editor.customLabels.template', 'Label template'); },
		get addLabel() { return localize('workbench.editor.customLabels.add', 'Add pattern'); },
		get removeLabel() { return localize('workbench.editor.customLabels.remove', 'Remove pattern'); },
		get incompleteMessage() { return localize('workbench.editor.customLabels.incomplete', 'Enter a file pattern and a label template.'); },
		get duplicateMessage() { return localize('workbench.editor.customLabels.duplicate', 'Each file pattern must be unique.'); },
	},
});

export const EditorFocusRecentEditorAfterCloseConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.focusRecentEditorAfterClose', scope: ConfigurationScope.WINDOW,
	schema: { type: 'boolean' }, defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('workbench.editor.focusRecentEditorAfterClose.invalid', 'Focus Recent Editor After Close must be true or false.'));
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.focusRecentEditorAfterClose.title', 'Workbench › Editor: Focus Recent Editor After Close'); },
		get description() { return localize('workbench.editor.focusRecentEditorAfterClose.description', 'Focus the most recently used editor when closing the active editor. When disabled, focus the next editor in tab order.'); },
		valueType: 'boolean',
	},
});

export const EditorCloseEmptyGroupsConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.closeEmptyGroups', scope: ConfigurationScope.WINDOW,
	schema: { type: 'boolean' }, defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('workbench.editor.closeEmptyGroups.invalid', 'Close Empty Groups must be true or false.'));
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.closeEmptyGroups.title', 'Workbench › Editor: Close Empty Groups'); },
		get description() { return localize('workbench.editor.closeEmptyGroups.description', 'Close an editor group when its last tab closes and omit empty groups from saved sessions. The last editor group stays open.'); },
		valueType: 'boolean',
	},
});

export const EditorOpenSideBySideDirectionConfiguration = configurationRegistry.registerConfiguration<'right' | 'down'>({
	key: 'workbench.editor.openSideBySideDirection', scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['right', 'down'] }, defaultValue: 'right',
	parse: value => {
		if (value !== 'right' && value !== 'down') throw new TypeError(localize('workbench.editor.openSideBySideDirection.invalid', 'Editor split direction must be right or down.'));
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.openSideBySideDirection.title', 'Workbench › Editor: Open Side by Side Direction'); },
		get description() { return localize('workbench.editor.openSideBySideDirection.description', 'Controls whether editors open side by side to the right or below.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'right' as const, label: localize('workbench.editor.openSideBySideDirection.right', 'Right') },
				{ value: 'down' as const, label: localize('workbench.editor.openSideBySideDirection.down', 'Down') },
			];
		},
	},
});

export const EditorTabSizingConfiguration = configurationRegistry.registerConfiguration<EditorTabSizing>({
	key: 'workbench.editor.tabSizing',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['fit', 'shrink', 'fixed'] },
	defaultValue: 'fit',
	parse: value => {
		if (value !== 'fit' && value !== 'shrink' && value !== 'fixed') {
			throw new TypeError(localize('workbench.editor.tabSizing.invalid', 'Invalid editor tab sizing. Use fit, shrink, or fixed.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.tabSizing.title', 'Workbench › Editor: Tab Sizing'); },
		get description() { return localize('workbench.editor.tabSizing.description', 'Controls the width of editor tabs when multiple tabs are shown. Fit shows full labels; Shrink reduces widths when space is limited; Fixed gives tabs equal widths.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'fit' as const, label: localize('workbench.editor.tabSizing.fit', 'Fit') },
				{ value: 'shrink' as const, label: localize('workbench.editor.tabSizing.shrink', 'Shrink') },
				{ value: 'fixed' as const, label: localize('workbench.editor.tabSizing.fixed', 'Fixed') },
			];
		},
	},
});

export const EditorTabSizingFixedMinWidthConfiguration = configurationRegistry.registerConfiguration<number>({
	key: 'workbench.editor.tabSizingFixedMinWidth',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'number', minimum: 38 },
	defaultValue: 50,
	parse: value => {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 38) {
			throw new TypeError(localize('workbench.editor.tabSizingFixedMinWidth.invalid', 'Minimum tab width must be a finite number of at least 38 pixels.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.tabSizingFixedMinWidth.title', 'Workbench › Editor: Tab Sizing Fixed Min Width'); },
		get description() { return localize('workbench.editor.tabSizingFixedMinWidth.description', 'Controls the minimum width in pixels of tabs when Tab Sizing is Fixed.'); },
		valueType: 'number', minimum: 38, maximum: Number.MAX_VALUE,
	},
});

export const EditorTabSizingFixedMaxWidthConfiguration = configurationRegistry.registerConfiguration<number>({
	key: 'workbench.editor.tabSizingFixedMaxWidth',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'number', minimum: 38 },
	defaultValue: 160,
	parse: value => {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 38) {
			throw new TypeError(localize('workbench.editor.tabSizingFixedMaxWidth.invalid', 'Maximum tab width must be a finite number of at least 38 pixels.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.tabSizingFixedMaxWidth.title', 'Workbench › Editor: Tab Sizing Fixed Max Width'); },
		get description() { return localize('workbench.editor.tabSizingFixedMaxWidth.description', 'Controls the maximum width in pixels of tabs when Tab Sizing is Fixed.'); },
		valueType: 'number', minimum: 38, maximum: Number.MAX_VALUE,
	},
});

export const EditorLabelFormatConfiguration = configurationRegistry.registerConfiguration<EditorLabelFormat>({
	key: 'workbench.editor.labelFormat',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['default', 'short', 'medium', 'long'] },
	defaultValue: 'default',
	parse: value => {
		if (value !== 'default' && value !== 'short' && value !== 'medium' && value !== 'long') {
			throw new TypeError(localize('workbench.editor.labelFormat.invalid', 'Invalid editor label format. Use default, short, medium, or long.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.labelFormat.title', 'Workbench › Editor: Label Format'); },
		get description() { return localize('workbench.editor.labelFormat.description', 'Controls directory information in editor tabs. Default only adds distinguishing paths when files have the same name in one editor group.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'default' as const, label: localize('workbench.editor.labelFormat.default', 'Default') },
				{ value: 'short' as const, label: localize('workbench.editor.labelFormat.short', 'Parent Directory') },
				{ value: 'medium' as const, label: localize('workbench.editor.labelFormat.medium', 'Relative Path') },
				{ value: 'long' as const, label: localize('workbench.editor.labelFormat.long', 'Absolute Path') },
			];
		},
	},
});

export const EditorTitleScrollbarSizingConfiguration = configurationRegistry.registerConfiguration<EditorTitleScrollbarSizing>({
	key: 'workbench.editor.titleScrollbarSizing',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['default', 'large'] },
	defaultValue: 'default',
	parse: value => value === 'large' ? 'large' : 'default',
	setting: {
		get title() { return localize('workbench.editor.titleScrollbarSizing.title', 'Workbench › Editor: Title Scrollbar Sizing'); },
		get description() { return localize('workbench.editor.titleScrollbarSizing.description', 'Controls the size of the scrollbars for editor tabs and breadcrumbs.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'default' as const, label: localize('workbench.editor.titleScrollbarSizing.default', 'Default') },
				{ value: 'large' as const, label: localize('workbench.editor.titleScrollbarSizing.large', 'Large') },
			];
		},
	},
});

export const EditorTitleScrollbarVisibilityConfiguration = configurationRegistry.registerConfiguration<EditorTitleScrollbarVisibility>({
	key: 'workbench.editor.titleScrollbarVisibility',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['auto', 'visible', 'hidden'] },
	defaultValue: 'auto',
	parse: value => value === 'visible' || value === 'hidden' ? value : 'auto',
	setting: {
		get title() { return localize('workbench.editor.titleScrollbarVisibility.title', 'Workbench › Editor: Title Scrollbar Visibility'); },
		get description() { return localize('workbench.editor.titleScrollbarVisibility.description', 'Controls when scrollbars for editor tabs and breadcrumbs are visible.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'auto' as const, label: localize('workbench.editor.titleScrollbarVisibility.auto', 'Auto') },
				{ value: 'visible' as const, label: localize('workbench.editor.titleScrollbarVisibility.visible', 'Visible') },
				{ value: 'hidden' as const, label: localize('workbench.editor.titleScrollbarVisibility.hidden', 'Hidden') },
			];
		},
	},
});

export const EditorTitleScrollbarPositionConfiguration = configurationRegistry.registerConfiguration<EditorTitleScrollbarPosition>({
	key: 'workbench.editor.titleScrollbarPosition',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['auto', 'top', 'bottom'] },
	defaultValue: 'auto',
	parse: value => value === 'top' || value === 'bottom' ? value : 'auto',
	setting: {
		get title() { return localize('workbench.editor.titleScrollbarPosition.title', 'Workbench › Editor: Tab Scrollbar Position'); },
		get description() { return localize('workbench.editor.titleScrollbarPosition.description', 'Positions the horizontal scrollbar for editor tabs. Follow Layout places it at the top in Modern and at the bottom in Flat.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'auto' as const, label: localize('workbench.editor.titleScrollbarPosition.auto', 'Follow Layout') },
				{ value: 'top' as const, label: localize('workbench.editor.titleScrollbarPosition.top', 'Top') },
				{ value: 'bottom' as const, label: localize('workbench.editor.titleScrollbarPosition.bottom', 'Bottom') },
			];
		},
	},
});

export const EditorTabsModeConfiguration = configurationRegistry.registerConfiguration<EditorTabsMode>({
	key: 'workbench.editor.showTabs',
	defaultValue: 'multiple',
	parse: value => value === 'single' || value === 'none' ? value : 'multiple',
	setting: {
		title: 'Workbench › Editor: Show Tabs',
		description: 'Controls whether editor groups show all tabs, only the active tab, or no tabs.',
		valueType: 'select',
		options: [
			{ value: 'multiple', label: 'Multiple' },
			{ value: 'single', label: 'Single' },
			{ value: 'none', label: 'None' },
		],
	},
});

export const EditorShowIconsConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.showIcons',
	defaultValue: true,
	parse: value => typeof value === 'boolean' ? value : true,
	setting: {
		get title() { return localize('workbench.editor.showIcons.title', 'Workbench › Editor: Show Icons'); },
		get description() { return localize('workbench.editor.showIcons.description', 'Show file icons in editor tabs.'); },
		valueType: 'boolean',
	},
});

export const EditorAutoSaveConfiguration = configurationRegistry.registerConfiguration<EditorAutoSaveMode>({
	key: 'files.autoSave',
	defaultValue: 'off',
	parse: value => value === 'afterDelay' || value === 'onFocusChange' || value === 'onWindowChange' ? value : 'off',
	setting: {
		title: 'Files: Auto Save',
		description: 'Controls when editors with unsaved changes are saved automatically.',
		valueType: 'select',
		options: [
			{ value: 'off', label: 'Off' },
			{ value: 'afterDelay', label: 'After Delay' },
			{ value: 'onFocusChange', label: 'On Focus Change' },
			{ value: 'onWindowChange', label: 'On Window Change' },
		],
	},
});

export const EditorAutoSaveDelayConfiguration = configurationRegistry.registerConfiguration<number>({
	key: 'files.autoSaveDelay',
	defaultValue: 1_000,
	parse: value => typeof value === 'number' && Number.isFinite(value) ? Math.min(60_000, Math.max(100, Math.round(value))) : 1_000,
	setting: {
		title: 'Files: Auto Save Delay',
		description: 'Delay in milliseconds before a dirty editor is automatically saved.',
		valueType: 'number',
		minimum: 100,
		maximum: 60_000,
	},
});

/** Reads computation settings shared by single-file and multi-file diff panes. */
export function getDiffComputationOptions(configuration: IConfigurationService, languageId: string): IDocumentDiffProviderOptions {
	return {
		ignoreTrimWhitespace: configuration.getValue<boolean>('diffEditor.ignoreTrimWhitespace', { overrideIdentifier: languageId }),
		maxComputationTimeMs: configuration.getValue<number>('diffEditor.maxComputationTime', { overrideIdentifier: languageId }),
		computeMoves: configuration.getValue<boolean>('diffEditor.experimental.showMoves'),
	};
}

export function getDiffWordWrap(configuration: IConfigurationService, languageId?: string): NonNullable<IEditorOptions['wordWrap']> {
	const overrides = { overrideIdentifier: languageId };
	const value = configuration.getValue<'off' | 'on' | 'inherit'>('diffEditor.wordWrap', overrides);
	return value === 'inherit' ? configuration.getValue<NonNullable<IEditorOptions['wordWrap']>>('editor.wordWrap', overrides) : value;
}
