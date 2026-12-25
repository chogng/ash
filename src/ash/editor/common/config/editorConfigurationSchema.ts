import type { IJSONSchemaSnippet, JsonSchema } from '../../../base/common/jsonSchema.js';
import { EDITOR_MODEL_DEFAULTS } from '../core/misc/textModelDefaults.js';
import { EDITOR_FONT_DEFAULTS } from './fontInfo.js';
import { diffEditorDefaultOptions } from './diffEditor.js';
import { editorOptionsRegistry, EditorLineWrapping, type IEditorOptions } from './editorOptions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationPropertySchema, type IConfigurationRegistry } from '../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import { localize } from '../../../nls.js';

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

/** Settings changed by the editor minimap menu in every editor host. */
export const EditorMinimapConfiguration = Object.freeze({
	enabled: configurationRegistry.registerConfiguration<boolean>({
		key: 'editor.minimap.enabled',
		defaultValue: true,
		parse: value => modelBoolean(value, 'editor.minimap.enabled'),
		setting: {
			title: localize('context.minimap.enabled', 'Minimap'),
			description: localize('context.minimap.enabled.description', 'Show a compact overview of the document.'),
			valueType: 'boolean',
		},
	}),
	renderCharacters: configurationRegistry.registerConfiguration<boolean>({
		key: 'editor.minimap.renderCharacters',
		defaultValue: true,
		parse: value => modelBoolean(value, 'editor.minimap.renderCharacters'),
		setting: {
			title: localize('context.minimap.renderCharacters', 'Render Characters'),
			description: localize('context.minimap.renderCharacters.description', 'Draw text characters in the minimap.'),
			valueType: 'boolean',
		},
	}),
	size: configurationRegistry.registerConfiguration<'proportional' | 'fill' | 'fit'>({
		key: 'editor.minimap.size',
		defaultValue: 'proportional',
		parse(value) {
			if (value === 'proportional' || value === 'fill' || value === 'fit') return value;
			throw new TypeError('editor.minimap.size must be proportional, fill, or fit');
		},
		setting: {
			title: localize('context.minimap.size', 'Vertical Size'),
			description: localize('context.minimap.size.description', 'Choose how the minimap uses the editor height.'),
			valueType: 'select',
			options: [
				{ value: 'proportional', label: localize('context.minimap.size.proportional', 'Proportional') },
				{ value: 'fill', label: localize('context.minimap.size.fill', 'Fill') },
				{ value: 'fit', label: localize('context.minimap.size.fit', 'Fit') },
			],
		},
	}),
	showSlider: configurationRegistry.registerConfiguration<'always' | 'mouseover'>({
		key: 'editor.minimap.showSlider',
		defaultValue: 'mouseover',
		parse(value) {
			if (value === 'always' || value === 'mouseover') return value;
			throw new TypeError('editor.minimap.showSlider must be always or mouseover');
		},
		setting: {
			title: localize('context.minimap.slider', 'Show Slider'),
			description: localize('context.minimap.slider.description', 'Choose when the minimap slider is visible.'),
			valueType: 'select',
			options: [
				{ value: 'mouseover', label: localize('context.minimap.slider.mouseover', 'Mouse Over') },
				{ value: 'always', label: localize('context.minimap.slider.always', 'Always') },
			],
		},
	}),
	side: configurationRegistry.registerConfiguration<'right' | 'left'>({
		key: 'editor.minimap.side',
		defaultValue: 'right',
		parse(value) {
			if (value === 'right' || value === 'left') return value;
			throw new TypeError('editor.minimap.side must be right or left');
		},
		setting: {
			title: localize('context.minimap.side', 'Side'),
			description: localize('context.minimap.side.description', 'Place the minimap on the left or right side of the editor.'),
			valueType: 'select',
			options: [
				{ value: 'right', label: localize('context.minimap.side.right', 'Right') },
				{ value: 'left', label: localize('context.minimap.side.left', 'Left') },
			],
		},
	}),
	autohide: configurationRegistry.registerConfiguration<'none' | 'mouseover' | 'scroll'>({
		key: 'editor.minimap.autohide',
		defaultValue: 'none',
		parse(value) {
			if (value === 'none' || value === 'mouseover' || value === 'scroll') return value;
			throw new TypeError(localize('context.minimap.autohide.invalid', 'Minimap auto hide must be none, mouseover, or scroll.'));
		},
		setting: {
			title: localize('context.minimap.autohide', 'Auto Hide'),
			description: localize('context.minimap.autohide.description', 'Choose when the minimap is visible.'),
			valueType: 'select',
			options: [
				{ value: 'none', label: localize('context.minimap.autohide.none', 'Always') },
				{ value: 'mouseover', label: localize('context.minimap.autohide.mouseover', 'Mouse Over') },
				{ value: 'scroll', label: localize('context.minimap.autohide.scroll', 'While Scrolling') },
			],
		},
	}),
	maxColumn: configurationRegistry.registerConfiguration<number>({
		key: 'editor.minimap.maxColumn',
		defaultValue: 120,
		parse(value) {
			if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 10000) {
				throw new RangeError(localize('context.minimap.integer.invalid', '{0} must be an integer between {1} and {2}.', 'editor.minimap.maxColumn', 1, 10000));
			}
			return value;
		},
		setting: {
			title: localize('context.minimap.maxColumn', 'Maximum Columns'),
			description: localize('context.minimap.maxColumn.description', 'Limit the number of columns drawn in the minimap.'),
			valueType: 'number',
			minimum: 1,
			maximum: 10000,
		},
	}),
	scale: configurationRegistry.registerConfiguration<number>({
		key: 'editor.minimap.scale',
		defaultValue: 1,
		parse(value) {
			if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 3) {
				throw new RangeError(localize('context.minimap.integer.invalid', '{0} must be an integer between {1} and {2}.', 'editor.minimap.scale', 1, 3));
			}
			return value;
		},
		setting: {
			title: localize('context.minimap.scale', 'Scale'),
			description: localize('context.minimap.scale.description', 'Choose the scale of content drawn in the minimap, from 1 to 3.'),
			valueType: 'number',
			minimum: 1,
			maximum: 3,
		},
	}),
	sectionHeaderFontSize: configurationRegistry.registerConfiguration<number>({
		key: 'editor.minimap.sectionHeaderFontSize',
		defaultValue: 9,
		parse(value) {
			if (typeof value !== 'number' || !Number.isFinite(value) || value < 4 || value > 32) {
				throw new RangeError(localize('context.minimap.number.invalid', '{0} must be a number between {1} and {2}.', 'editor.minimap.sectionHeaderFontSize', 4, 32));
			}
			return value;
		},
		setting: {
			title: localize('context.minimap.sectionHeaderFontSize', 'Section Header Font Size'),
			description: localize('context.minimap.sectionHeaderFontSize.description', 'Set the font size of section headers in the minimap.'),
			valueType: 'number',
			minimum: 4,
			maximum: 32,
		},
	}),
	sectionHeaderLetterSpacing: configurationRegistry.registerConfiguration<number>({
		key: 'editor.minimap.sectionHeaderLetterSpacing',
		defaultValue: 1,
		parse(value) {
			if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 5) {
				throw new RangeError(localize('context.minimap.number.invalid', '{0} must be a number between {1} and {2}.', 'editor.minimap.sectionHeaderLetterSpacing', 0, 5));
			}
			return value;
		},
		setting: {
			title: localize('context.minimap.sectionHeaderLetterSpacing', 'Section Header Letter Spacing'),
			description: localize('context.minimap.sectionHeaderLetterSpacing.description', 'Set the spacing between section header characters in the minimap.'),
			valueType: 'number',
			minimum: 0,
			maximum: 5,
		},
	}),
	showRegionSectionHeaders: configurationRegistry.registerConfiguration<boolean>({
		key: 'editor.minimap.showRegionSectionHeaders',
		defaultValue: true,
		parse: value => modelBoolean(value, 'editor.minimap.showRegionSectionHeaders'),
		setting: {
			title: localize('context.minimap.showRegionSectionHeaders', 'Region Section Headers'),
			description: localize('context.minimap.showRegionSectionHeaders.description', 'Show named regions as section headers in the minimap.'),
			valueType: 'boolean',
		},
	}),
	showMarkSectionHeaders: configurationRegistry.registerConfiguration<boolean>({
		key: 'editor.minimap.showMarkSectionHeaders',
		defaultValue: true,
		parse: value => modelBoolean(value, 'editor.minimap.showMarkSectionHeaders'),
		setting: {
			title: localize('context.minimap.showMarkSectionHeaders', 'MARK Section Headers'),
			description: localize('context.minimap.showMarkSectionHeaders.description', 'Show MARK comments as section headers in the minimap.'),
			valueType: 'boolean',
		},
	}),
	markSectionHeaderRegex: configurationRegistry.registerConfiguration<string>({
		key: 'editor.minimap.markSectionHeaderRegex',
		defaultValue: '\\bMARK:\\s*(?<separator>\\-?)\\s*(?<label>.*)$',
		parse(value) {
			if (typeof value !== 'string') throw new TypeError(localize('context.minimap.pattern.invalid', 'The MARK section header pattern must be a valid regular expression.'));
			try {
				new RegExp(value);
			} catch {
				throw new TypeError(localize('context.minimap.pattern.invalid', 'The MARK section header pattern must be a valid regular expression.'));
			}
			return value;
		},
		setting: {
			title: localize('context.minimap.markSectionHeaderRegex', 'MARK Section Header Pattern'),
			description: localize('context.minimap.markSectionHeaderRegex.description', 'Match MARK section headers with a regular expression containing a named label group.'),
			valueType: 'text',
			placeholder: '',
		},
	}),
});

/** The common configuration node shape used by VS Code settings tooling. */
export interface EditorConfigurationNode {
	readonly id: string;
	readonly order: number;
	readonly type: 'object';
	readonly title: string;
	readonly scope: 'language-overridable';
	readonly properties: Record<string, JsonSchema>;
	readonly additionalProperties?: boolean | JsonSchema;
}

export const editorConfigurationBaseNode = Object.freeze({
	id: 'editor',
	order: 5,
	type: 'object' as const,
	title: 'Editor',
	scope: 'language-overridable' as const,
});

const properties: Record<string, JsonSchema> = {
	'editor.tabSize': {
		type: 'number',
		default: EDITOR_MODEL_DEFAULTS.tabSize,
		minimum: 1,
		maximum: 100,
		description: 'The number of spaces a tab is equal to.',
	},
	'editor.indentSize': {
		anyOf: [
			{ type: 'string', enum: ['tabSize'] },
			{ type: 'number', minimum: 1 },
		],
		default: 'tabSize',
		description: 'The number of spaces used for indentation, or "tabSize" to use editor.tabSize.',
	},
	'editor.insertSpaces': {
		type: 'boolean',
		default: EDITOR_MODEL_DEFAULTS.insertSpaces,
		description: 'Insert spaces when pressing Tab.',
	},
	'editor.detectIndentation': {
		type: 'boolean',
		default: EDITOR_MODEL_DEFAULTS.detectIndentation,
		description: 'Detect editor.tabSize and editor.insertSpaces from file contents.',
	},
	'editor.trimAutoWhitespace': {
		type: 'boolean',
		default: EDITOR_MODEL_DEFAULTS.trimAutoWhitespace,
		description: 'Remove trailing auto-inserted whitespace.',
	},
	'editor.largeFileOptimizations': {
		type: 'boolean',
		default: EDITOR_MODEL_DEFAULTS.largeFileOptimizations,
		description: 'Disable memory-intensive features for large files.',
	},
	'editor.wordBasedSuggestions': {
		type: 'string',
		enum: ['off', 'offWithInlineSuggestions', 'currentDocument', 'matchingDocuments', 'allDocuments'],
		default: 'offWithInlineSuggestions',
		description: 'Controls whether completions use words from the document.',
	},
	'editor.semanticHighlighting.enabled': {
		enum: [true, false, 'configuredByTheme'],
		default: 'configuredByTheme',
		description: 'Controls whether semantic highlighting is shown.',
	},
	'editor.stablePeek': {
		type: 'boolean',
		default: false,
		description: 'Keep peek editors open when their content is activated or Escape is pressed.',
	},
	'editor.maxTokenizationLineLength': {
		type: 'integer',
		default: 20_000,
		minimum: 1,
		description: 'Lines above this length are not tokenized for performance reasons.',
	},
	'editor.experimental.asyncTokenization': {
		type: 'boolean',
		default: true,
		tags: ['experimental'],
	},
	'editor.experimental.asyncTokenizationLogging': {
		type: 'boolean',
		default: false,
		description: 'Log asynchronous tokenization decisions for diagnostics.',
	},
	'editor.experimental.asyncTokenizationVerification': {
		type: 'boolean',
		default: false,
		tags: ['experimental'],
		description: 'Verify asynchronous tokenization against the synchronous tokenizer.',
	},
	'editor.textBufferBackend': {
		type: 'string',
		enum: ['typescript', 'rust'],
		default: 'typescript',
		tags: ['experimental'],
		description: 'Select the text buffer for newly opened files. Reload the window to switch existing editors.',
	},
	'editor.experimental.treeSitterTelemetry': {
		type: 'boolean',
		default: false,
		tags: ['experimental'],
	},
	'editor.language.brackets': {
		type: ['array', 'null'],
		default: null,
		items: {
			type: 'array',
			items: [
				{ type: 'string' },
				{ type: 'string' },
			],
		},
	},
	'editor.language.colorizedBracketPairs': {
		type: ['array', 'null'],
		default: null,
		items: {
			type: 'array',
			items: [
				{ type: 'string' },
				{ type: 'string' },
			],
		},
	},
	'editor.fontFamily': { type: 'string', default: EDITOR_FONT_DEFAULTS.fontFamily },
	'editor.fontSize': { type: 'number', default: EDITOR_FONT_DEFAULTS.fontSize, minimum: 6, maximum: 100 },
	'editor.lineHeight': { type: 'number', default: EDITOR_FONT_DEFAULTS.lineHeight, minimum: 0, maximum: 150 },
	'editor.fontLigatures': { type: ['boolean', 'string'], default: false },
	'editor.fontVariations': { type: ['boolean', 'string'], default: false },
	'editor.wordWrap': {
		type: 'string',
		enum: ['off', 'on', 'wordWrapColumn', 'bounded'],
		default: EditorLineWrapping.Off,
	},
	'editor.wordWrapColumn': { type: 'number', default: 80, minimum: 1 },
	'editor.wrappingStrategy': { type: 'string', enum: ['simple', 'advanced'], default: 'simple' },
	'editor.wrappingIndent': { type: 'string', enum: ['none', 'same', 'indent', 'deepIndent'], default: 'same' },
	'editor.renderWhitespace': { type: 'string', enum: ['none', 'boundary', 'selection', 'trailing', 'all'], default: 'selection' },
	'editor.renderControlCharacters': { type: 'boolean', default: true },
	'editor.renderLineHighlight': { type: 'string', enum: ['none', 'gutter', 'line', 'all'], default: 'line' },
	'editor.renderLineHighlightOnlyWhenFocus': { type: 'boolean', default: false },
	'editor.scrollBeyondLastLine': { type: 'boolean', default: true },
	'editor.scrollBeyondLastColumn': { type: 'number', default: 4, minimum: 0 },
	'editor.smoothScrolling': { type: 'boolean', default: false },
	'editor.automaticLayout': { type: 'boolean', default: false },
	'editor.mouseWheelZoom': { type: 'boolean', default: false },
	'editor.mouseStyle': { type: 'string', enum: ['text', 'default', 'copy'], default: 'text' },
	'editor.cursorBlinking': { type: 'string', enum: ['blink', 'smooth', 'phase', 'expand', 'solid'], default: 'blink' },
	'editor.cursorSmoothCaretAnimation': { type: 'string', enum: ['off', 'explicit', 'on'], default: 'off' },
	'editor.cursorStyle': { type: 'string', enum: ['line', 'block', 'underline', 'line-thin', 'block-outline', 'underline-thin'], default: 'line' },
	'editor.cursorWidth': { type: 'number', default: 0, minimum: 0 },
	'editor.cursorSurroundingLines': { type: 'number', default: 0, minimum: 0 },
	'editor.cursorSurroundingLinesStyle': { type: 'string', enum: ['default', 'all'], default: 'default' },
	'editor.lineNumbersMinChars': { type: 'number', default: 5, minimum: 1 },
	'editor.glyphMargin': { type: 'boolean', default: true },
	'editor.lineDecorationsWidth': { type: ['number', 'string'], default: 10 },
	'editor.overviewRulerLanes': { type: 'number', default: 3, minimum: 0, maximum: 3 },
	'editor.overviewRulerBorder': { type: 'boolean', default: true },
	'editor.revealHorizontalRightPadding': { type: 'number', default: 15, minimum: 0 },
	'editor.roundedSelection': { type: 'boolean', default: true },
	'editor.selectionClipboard': { type: 'boolean', default: true },
	'editor.emptySelectionClipboard': { type: 'boolean', default: true },
	'editor.copyWithSyntaxHighlighting': { type: 'boolean', default: true },
	'editor.links': { type: 'boolean', default: true },
	'editor.colorDecorators': { type: 'boolean', default: true },
	'editor.colorDecoratorsActivatedOn': { type: 'string', enum: ['clickAndHover', 'click', 'hover'], default: 'clickAndHover' },
	'editor.colorDecoratorsLimit': { type: 'number', default: 500, minimum: 0 },
	'editor.columnSelection': { type: 'boolean', default: false },
	'editor.multiCursorModifier': { type: 'string', enum: ['ctrlCmd', 'alt'], default: 'alt' },
	'editor.multiCursorMergeOverlapping': { type: 'boolean', default: true },
	'editor.multiCursorLimit': { type: 'number', default: 10_000, minimum: 1 },
	'editor.accessibilitySupport': { type: 'string', enum: ['auto', 'off', 'on'], default: 'auto' },
	'editor.accessibilityPageSize': { type: 'number', default: 500, minimum: 1 },
	'editor.tabFocusMode': { type: 'boolean', default: false },
	'editor.find.cursorMoveOnType': { type: 'boolean', default: true },
	'editor.find.findOnType': { type: 'boolean', default: true },
	'editor.find.seedSearchStringFromSelection': { type: 'string', enum: ['never', 'always', 'selection'], default: 'always' },
	'editor.find.autoFindInSelection': { type: 'string', enum: ['never', 'always', 'multiline'], default: 'never' },
	'editor.find.loop': { type: 'boolean', default: true },
	'editor.find.closeOnResult': { type: 'boolean', default: false },
	'editor.find.history': { type: 'string', enum: ['never', 'workspace'], default: 'workspace' },
	'editor.find.replaceHistory': { type: 'string', enum: ['never', 'workspace'], default: 'workspace' },
	'editor.autoClosingBrackets': { type: 'string', enum: ['always', 'languageDefined', 'beforeWhitespace', 'never'], default: 'languageDefined' },
	'editor.autoClosingQuotes': { type: 'string', enum: ['always', 'languageDefined', 'beforeWhitespace', 'never'], default: 'languageDefined' },
	'editor.autoClosingDelete': { type: 'string', enum: ['always', 'auto', 'never'], default: 'auto' },
	'editor.autoClosingOvertype': { type: 'string', enum: ['always', 'auto', 'never'], default: 'auto' },
	'editor.autoSurround': { type: 'string', enum: ['languageDefined', 'quotes', 'brackets', 'never'], default: 'languageDefined' },
	'editor.autoIndent': { type: 'string', enum: ['none', 'keep', 'brackets', 'advanced', 'full'], default: 'full' },
	'editor.autoIndentOnPaste': { type: 'boolean', default: false },
	'editor.formatOnType': { type: 'boolean', default: false },
	'editor.formatOnPaste': { type: 'boolean', default: false },
	'editor.codeLens': { type: 'boolean', default: true },
	'editor.codeLensFontFamily': { type: 'string', default: '' },
	'editor.codeLensFontSize': { type: 'number', default: 0, minimum: 0 },
	'editor.folding': { type: 'boolean', default: true },
	'editor.foldingStrategy': { type: 'string', enum: ['auto', 'indentation'], default: 'auto' },
	'editor.foldingHighlight': { type: 'boolean', default: true },
	'editor.foldingMaximumRegions': { type: 'number', default: 5000, minimum: 10, maximum: 65000 },
	'editor.showFoldingControls': { type: 'string', enum: ['always', 'never', 'mouseover'], default: 'mouseover' },
	'editor.matchBrackets': { type: 'string', enum: ['never', 'near', 'always'], default: 'always' },
	'editor.suggestOnTriggerCharacters': { type: 'boolean', default: true },
	'editor.acceptSuggestionOnEnter': { type: 'string', enum: ['on', 'smart', 'off'], default: 'on' },
	'editor.acceptSuggestionOnCommitCharacter': { type: 'boolean', default: true },
	'editor.snippetSuggestions': { type: 'string', enum: ['top', 'bottom', 'inline', 'none'], default: 'inline' },
	'editor.suggestSelection': { type: 'string', enum: ['first', 'recentlyUsed', 'recentlyUsedByPrefix'], default: 'first' },
	'editor.suggestFontSize': { type: 'number', default: 0, minimum: 0 },
	'editor.suggestLineHeight': { type: 'number', default: 0, minimum: 0 },
	'editor.tabCompletion': { type: 'string', enum: ['on', 'off', 'onlySnippets'], default: 'off' },
	'editor.selectionHighlight': { type: 'boolean', default: true },
	'editor.selectionHighlightMultiline': { type: 'boolean', default: false },
	'editor.selectionHighlightMaxLength': { type: 'number', default: 200, minimum: 0 },
	'editor.occurrencesHighlight': { type: 'string', enum: ['off', 'singleFile', 'multiFile'], default: 'singleFile' },
	'editor.occurrencesHighlightDelay': { type: 'number', default: 250, minimum: 0, maximum: 2000 },
	'editor.unusualLineTerminators': { type: 'string', enum: ['auto', 'off', 'prompt'], default: 'prompt' },
	'editor.useTabStops': { type: 'boolean', default: true },
	'editor.trimWhitespaceOnDelete': { type: 'boolean', default: false },
	'editor.wordBreak': { type: 'string', enum: ['normal', 'keepAll'], default: 'normal' },
	'editor.wordSeparators': { type: 'string', default: `~!@#$%^&*()-=+[\\]{}\\\\|;:'\",.<>/?` },
	'editor.defaultColorDecorators': { type: 'string', enum: ['auto', 'always', 'never'], default: 'auto' },
	'editor.renderValidationDecorations': { type: 'string', enum: ['editable', 'on', 'off'], default: 'editable' },
	'editor.minimap.enabled': { type: 'boolean', default: true },
	'editor.minimap.side': { type: 'string', enum: ['right', 'left'], default: 'right' },
	'editor.minimap.size': { type: 'string', enum: ['proportional', 'fill', 'fit'], default: 'proportional' },
	'editor.minimap.renderCharacters': { type: 'boolean', default: true },
	'editor.minimap.showSlider': { type: 'string', enum: ['always', 'mouseover'], default: 'mouseover' },
	'editor.minimap.maxColumn': { type: 'integer', default: 120, minimum: 1, maximum: 10_000 },
	'editor.minimap.scale': { type: 'integer', default: 1, minimum: 1, maximum: 3 },
	'editor.minimap.autohide': { type: 'string', enum: ['none', 'mouseover', 'scroll'], default: 'none' },
	'editor.minimap.showRegionSectionHeaders': { type: 'boolean', default: true },
	'editor.minimap.showMarkSectionHeaders': { type: 'boolean', default: true },
	'editor.minimap.markSectionHeaderRegex': { type: 'string', default: '\\bMARK:\\s*(?<separator>\\-?)\\s*(?<label>.*)$' },
	'editor.minimap.sectionHeaderFontSize': { type: 'number', default: 9, minimum: 4, maximum: 32 },
	'editor.minimap.sectionHeaderLetterSpacing': { type: 'number', default: 1, minimum: 0, maximum: 5 },
	'editor.scrollbar.vertical': { type: 'string', enum: ['auto', 'visible', 'hidden'], default: 'auto' },
	'editor.scrollbar.horizontal': { type: 'string', enum: ['auto', 'visible', 'hidden'], default: 'auto' },
	'editor.scrollbar.verticalScrollbarSize': { type: 'number', default: 14, minimum: 0 },
	'editor.scrollbar.horizontalScrollbarSize': { type: 'number', default: 14, minimum: 0 },
	'editor.stickyScroll.enabled': { type: 'boolean', default: true },
	'editor.stickyScroll.maxLineCount': { type: 'number', default: 5, minimum: 1 },
	'editor.bracketPairColorization.enabled': { type: 'boolean', default: EDITOR_MODEL_DEFAULTS.bracketPairColorizationOptions.enabled },
	'editor.bracketPairColorization.independentColorPoolPerBracketType': { type: 'boolean', default: EDITOR_MODEL_DEFAULTS.bracketPairColorizationOptions.independentColorPoolPerBracketType },
	'editor.unicodeHighlight.invisibleCharacters': { type: 'boolean', default: true },
	'editor.unicodeHighlight.ambiguousCharacters': { type: 'boolean', default: true },
	'editor.unicodeHighlight.includeComments': { type: 'boolean', default: false },
	'editor.inlineSuggest.enabled': { type: 'boolean', default: true },
	'editor.parameterHints.enabled': { type: 'boolean', default: true },
	'editor.inlayHints.enabled': { type: 'boolean', default: true },
	'diffEditor.maxComputationTime': { type: 'number', default: diffEditorDefaultOptions.maxComputationTime, minimum: 0 },
	'diffEditor.maxFileSize': { type: 'number', default: diffEditorDefaultOptions.maxFileSize, minimum: 0 },
	'diffEditor.renderSideBySide': { type: 'boolean', default: diffEditorDefaultOptions.renderSideBySide },
	'diffEditor.enableSplitViewResizing': { type: 'boolean', default: diffEditorDefaultOptions.enableSplitViewResizing },
	'diffEditor.splitViewDefaultRatio': { type: 'number', default: diffEditorDefaultOptions.splitViewDefaultRatio, minimum: 0.1, maximum: 0.9 },
	'diffEditor.renderSideBySideInlineBreakpoint': { type: 'number', default: diffEditorDefaultOptions.renderSideBySideInlineBreakpoint, minimum: 0 },
	'diffEditor.useInlineViewWhenSpaceIsLimited': { type: 'boolean', default: diffEditorDefaultOptions.useInlineViewWhenSpaceIsLimited },
	'diffEditor.renderMarginRevertIcon': { type: 'boolean', default: diffEditorDefaultOptions.renderMarginRevertIcon },
	'diffEditor.renderGutterMenu': { type: 'boolean', default: diffEditorDefaultOptions.renderGutterMenu },
	'diffEditor.renderOverviewRuler': { type: 'boolean', default: diffEditorDefaultOptions.renderOverviewRuler },
	'diffEditor.ignoreTrimWhitespace': { type: 'boolean', default: diffEditorDefaultOptions.ignoreTrimWhitespace },
	'diffEditor.renderIndicators': { type: 'boolean', default: diffEditorDefaultOptions.renderIndicators },
	'diffEditor.codeLens': { type: 'boolean', default: diffEditorDefaultOptions.diffCodeLens },
	'diffEditor.wordWrap': { type: 'string', enum: ['off', 'on', 'inherit'], default: diffEditorDefaultOptions.diffWordWrap },
	'diffEditor.diffAlgorithm': { type: 'string', enum: ['legacy', 'advanced', 'advanced-external', 'advanced-wasm'], default: diffEditorDefaultOptions.diffAlgorithm },
	'diffEditor.hideUnchangedRegions.enabled': { type: 'boolean', default: diffEditorDefaultOptions.hideUnchangedRegions.enabled },
	'diffEditor.hideUnchangedRegions.revealLineCount': { type: 'integer', default: diffEditorDefaultOptions.hideUnchangedRegions.revealLineCount, minimum: 1 },
	'diffEditor.hideUnchangedRegions.minimumLineCount': { type: 'integer', default: diffEditorDefaultOptions.hideUnchangedRegions.minimumLineCount, minimum: 1 },
	'diffEditor.hideUnchangedRegions.contextLineCount': { type: 'integer', default: diffEditorDefaultOptions.hideUnchangedRegions.contextLineCount, minimum: 1 },
	'diffEditor.experimental.showMoves': { type: 'boolean', default: diffEditorDefaultOptions.experimental.showMoves },
	'diffEditor.experimental.showEmptyDecorations': { type: 'boolean', default: diffEditorDefaultOptions.experimental.showEmptyDecorations },
	'diffEditor.experimental.useTrueInlineView': { type: 'boolean', default: diffEditorDefaultOptions.experimental.useTrueInlineView },
};

/** JSON schema for the editor settings namespace. */
export const editorConfiguration: EditorConfigurationNode = {
	...editorConfigurationBaseNode,
	properties,
};

// Add schemas contributed by option descriptors, as in VS Code's registry.
for (const editorOption of editorOptionsRegistry) {
	const schema = editorOption?.schema;
	if (!schema) continue;
	if (isConfigurationPropertySchema(schema)) {
		properties[`editor.${editorOption.name}`] = schema;
	} else {
		for (const [key, value] of Object.entries(schema)) properties[key] = value;
	}
}

// VS Code's registry contributes a schema for nearly every public option. A
// Ash adapter may not need the full browser computation yet, but settings
// consumers should still see the same option names and basic value shape.
const internalOptionNames = new Set([
	'fontInfo',
	'effectiveCursorStyle',
	'editorClassName',
	'pixelRatio',
	'layoutInfo',
	'wrappingInfo',
	'wrappingIndent',
	'wrappingStrategy',
	'effectiveEditContext',
	'effectiveAllowVariableFonts',
]);
for (const editorOption of editorOptionsRegistry) {
	if (!editorOption || internalOptionNames.has(editorOption.name)) continue;
	const key = `editor.${editorOption.name}`;
	if (!properties[key]) properties[key] = schemaForDefault(editorOption.defaultValue);
}

let cachedEditorConfigurationKeys: ReadonlySet<string> | undefined;

function getEditorConfigurationKeys(): ReadonlySet<string> {
	if (!cachedEditorConfigurationKeys) cachedEditorConfigurationKeys = new Set(Object.keys(properties));
	return cachedEditorConfigurationKeys;
}

/** Returns whether a relative key belongs to the editor configuration namespace. */
export function isEditorConfigurationKey(key: string): boolean {
	return getEditorConfigurationKeys().has(`editor.${key}`);
}

/** Returns whether a relative key belongs to the diff-editor configuration namespace. */
export function isDiffEditorConfigurationKey(key: string): boolean {
	return getEditorConfigurationKeys().has(`diffEditor.${key}`);
}

/** Adds host-provided font snippets to the editor font-family setting. */
export async function registerEditorFontConfigurations(getFontSnippets: () => Promise<IJSONSchemaSnippet[]>): Promise<void> {
	const snippets = await getFontSnippets();
	const fontFamilySchema = properties['editor.fontFamily'];
	if (!fontFamilySchema) return;
	properties['editor.fontFamily'] = { ...fontFamilySchema, defaultSnippets: Object.freeze([...snippets]) };
	cachedEditorConfigurationKeys = undefined;
	configurationRegistry.notifyConfigurationSchemaUpdated();
}

function isConfigurationPropertySchema(schema: IConfigurationPropertySchema | { [path: string]: IConfigurationPropertySchema; }): schema is IConfigurationPropertySchema {
	return typeof schema === 'object' && (
		schema.type !== undefined ||
		schema.anyOf !== undefined ||
		schema.allOf !== undefined ||
		schema.oneOf !== undefined ||
		schema.enum !== undefined
	);
}

function schemaForDefault(value: unknown): JsonSchema {
	if (typeof value === 'boolean') return { type: 'boolean', default: value };
	if (typeof value === 'number') return { type: 'number', default: value };
	if (typeof value === 'string') return { type: 'string', default: value };
	if (Array.isArray(value)) return { type: 'array', default: Object.freeze([...value]) };
	if (value && typeof value === 'object') return { type: 'object' };
	return {};
}

for (const [key, defaultValue, title, description] of [
	['diffEditor.renderIndicators', diffEditorDefaultOptions.renderIndicators, () => localize('diffEditor.indicators.title', 'Diff indicators'), () => localize('diffEditor.indicators.description', 'Show plus and minus signs beside added and removed lines.')],
	['diffEditor.renderMarginRevertIcon', diffEditorDefaultOptions.renderMarginRevertIcon, () => localize('diffEditor.revertIcon.title', 'Revert change buttons'), () => localize('diffEditor.revertIcon.description', 'Show buttons to revert changes in the modified editor margin.')],
	['diffEditor.renderGutterMenu', diffEditorDefaultOptions.renderGutterMenu, () => localize('diffEditor.gutterMenu.title', 'Change actions'), () => localize('diffEditor.gutterMenu.description', 'Show contributed actions beside changed blocks and selected changes.')],
	['diffEditor.renderOverviewRuler', diffEditorDefaultOptions.renderOverviewRuler, () => localize('diffEditor.overviewRuler.title', 'Diff overview ruler'), () => localize('diffEditor.overviewRuler.description', 'Show differences and the current viewport in the diff overview ruler.')],
	['diffEditor.experimental.showMoves', diffEditorDefaultOptions.experimental.showMoves, () => localize('diffEditor.showMoves.title', 'Show moved code'), () => localize('diffEditor.showMoves.description', 'Detect and connect code blocks that moved between the original and modified documents.')],
] as const) {
	configurationRegistry.registerConfiguration({
		key,
		defaultValue,
		parse: value => modelBoolean(value, key),
		setting: {
			get title() { return title(); },
			get description() { return description(); },
			valueType: 'boolean',
		},
	});
}

configurationRegistry.registerConfiguration<'typescript' | 'rust'>({
	key: 'editor.textBufferBackend',
	defaultValue: 'typescript',
	parse(value) {
		if (value === 'typescript' || value === 'rust') return value;
		throw new RangeError('Expected typescript or rust');
	},
});

// Schema entries alone do not participate in effective configuration values.
// Keep optional performance measurements disabled until explicitly requested.
for (const key of ['editor.experimental.treeSitterTelemetry']) {
	configurationRegistry.registerConfiguration<boolean>({ key, defaultValue: false, parse: value => modelBoolean(value, key) });
}

// The schema owner also registers the model settings consumed by editor services.
configurationRegistry.registerConfiguration<number>({
	key: 'editor.foldingMaximumRegions',
	defaultValue: 5000,
	scope: ConfigurationScope.LANGUAGE_OVERRIDABLE,
	parse(value: unknown): number {
		if (!Number.isSafeInteger(value) || (value as number) < 10 || (value as number) > 65000) {
			throw new RangeError(localize('limitIndicator.foldingInvalid', 'The folding region limit must be an integer between {0} and {1}.', 10, 65000));
		}
		return value as number;
	},
	setting: {
		valueType: 'number', minimum: 10, maximum: 65000,
		get title() { return localize('limitIndicator.foldingTitle', 'Maximum folding regions'); },
		get description() { return localize('limitIndicator.foldingDescription', 'Limit the number of folding regions available in each editor.'); },
	},
});

configurationRegistry.registerConfiguration<boolean>({
	key: 'editor.formatOnType',
	defaultValue: false,
	scope: ConfigurationScope.LANGUAGE_OVERRIDABLE,
	parse: value => modelBoolean(value, 'editor.formatOnType'),
	setting: {
		valueType: 'boolean',
		get title() { return localize('editor.formatOnType.title', 'Format on type'); },
		get description() { return localize('editor.formatOnType.description', 'Format the current line after typing a character supported by the language formatter.'); },
	},
});

configurationRegistry.registerConfiguration<NonNullable<IEditorOptions['tabCompletion']>>({
	key: 'editor.tabCompletion',
	defaultValue: 'off',
	scope: ConfigurationScope.LANGUAGE_OVERRIDABLE,
	schema: properties['editor.tabCompletion'],
	parse: value => {
		if (value === 'off' || value === 'on' || value === 'onlySnippets') return value;
		throw new TypeError('editor.tabCompletion must be off, on, or onlySnippets');
	},
});

configurationRegistry.registerConfiguration({
	key: 'diffEditor.ignoreTrimWhitespace',
	defaultValue: diffEditorDefaultOptions.ignoreTrimWhitespace,
	parse(value) {
		if (typeof value !== 'boolean') throw new TypeError('diffEditor.ignoreTrimWhitespace must be a boolean');
		return value;
	},
	setting: {
		title: 'Ignore trim whitespace in diffs',
		description: 'Ignore changes in leading or trailing whitespace when comparing files.',
		valueType: 'boolean',
	},
});
configurationRegistry.registerConfiguration({
	key: 'diffEditor.maxComputationTime',
	defaultValue: diffEditorDefaultOptions.maxComputationTime,
	parse(value) {
		if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
			throw new RangeError('diffEditor.maxComputationTime must be a non-negative integer');
		}
		return value;
	},
	setting: {
		title: localize('diffEditor.maxComputationTime.title', 'Max computation time'),
		description: localize('diffEditor.maxComputationTime.description', 'Maximum time in milliseconds to compute a diff. Set to 0 for no time limit.'),
		valueType: 'number',
		minimum: 0,
		maximum: Number.MAX_SAFE_INTEGER,
	},
});
configurationRegistry.registerConfiguration({
	key: 'diffEditor.enableSplitViewResizing',
	defaultValue: diffEditorDefaultOptions.enableSplitViewResizing,
	parse: value => modelBoolean(value, 'diffEditor.enableSplitViewResizing'),
	setting: {
		title: localize('diffEditor.enableSplitViewResizing.title', 'Resize diff editor columns'),
		description: localize('diffEditor.enableSplitViewResizing.description', 'Allow dragging the separator between the original and modified editors.'),
		valueType: 'boolean',
	},
});
configurationRegistry.registerConfiguration({
	key: 'diffEditor.splitViewDefaultRatio',
	defaultValue: diffEditorDefaultOptions.splitViewDefaultRatio,
	parse(value) {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.1 || value > 0.9) {
			throw new RangeError('diffEditor.splitViewDefaultRatio must be between 0.1 and 0.9');
		}
		return value;
	},
	setting: {
		title: localize('diffEditor.splitViewDefaultRatio.title', 'Default diff column ratio'),
		description: localize('diffEditor.splitViewDefaultRatio.description', 'Portion of the diff editor width used by the original editor before resizing.'),
		valueType: 'number',
		minimum: 0.1,
		maximum: 0.9,
	},
});
configurationRegistry.registerConfiguration({
	key: 'diffEditor.renderSideBySideInlineBreakpoint',
	defaultValue: diffEditorDefaultOptions.renderSideBySideInlineBreakpoint,
	parse(value) {
		if (!Number.isSafeInteger(value) || (value as number) < 0) {
			throw new RangeError('diffEditor.renderSideBySideInlineBreakpoint must be a non-negative integer');
		}
		return value as number;
	},
	setting: {
		title: localize('diffEditor.inlineBreakpoint.title', 'Inline diff width'),
		description: localize('diffEditor.inlineBreakpoint.description', 'Show one column when the diff editor is at or below this width in pixels.'),
		valueType: 'number',
		minimum: 0,
		maximum: Number.MAX_SAFE_INTEGER,
	},
});
configurationRegistry.registerConfiguration({
	key: 'diffEditor.hideUnchangedRegions.enabled',
	defaultValue: diffEditorDefaultOptions.hideUnchangedRegions.enabled,
	parse: value => modelBoolean(value, 'diffEditor.hideUnchangedRegions.enabled'),
	setting: {
		title: localize('diffEditor.hideUnchanged.title', 'Hide unchanged regions'),
		description: localize('diffEditor.hideUnchanged.description', 'Collapse long unchanged regions in a diff.'),
		valueType: 'boolean',
	},
});
for (const [key, defaultValue, title, description] of [
	[
		'diffEditor.hideUnchangedRegions.contextLineCount',
		diffEditorDefaultOptions.hideUnchangedRegions.contextLineCount,
		localize('diffEditor.hideUnchanged.contextTitle', 'Context lines'),
		localize('diffEditor.hideUnchanged.contextDescription', 'Keep this many unchanged lines visible beside each change.'),
	],
	[
		'diffEditor.hideUnchangedRegions.minimumLineCount',
		diffEditorDefaultOptions.hideUnchangedRegions.minimumLineCount,
		localize('diffEditor.hideUnchanged.minimumTitle', 'Minimum hidden lines'),
		localize('diffEditor.hideUnchanged.minimumDescription', 'Only collapse a region when at least this many lines can be hidden.'),
	],
	[
		'diffEditor.hideUnchangedRegions.revealLineCount',
		diffEditorDefaultOptions.hideUnchangedRegions.revealLineCount,
		localize('diffEditor.hideUnchanged.revealTitle', 'Reveal lines'),
		localize('diffEditor.hideUnchanged.revealDescription', 'Show this many lines when expanding a collapsed region.'),
	],
] as const) {
	configurationRegistry.registerConfiguration({
		key,
		defaultValue,
		parse(value) {
			if (!Number.isSafeInteger(value) || (value as number) < 1) throw new RangeError(`${key} must be a positive integer`);
			return value as number;
		},
		setting: { title, description, valueType: 'number', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
	});
}
configurationRegistry.registerConfiguration({
	key: 'editor.maxTokenizationLineLength',
	defaultValue: 20_000,
	parse(value) {
		if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
			throw new RangeError('editor.maxTokenizationLineLength must be a positive integer');
		}
		return value;
	},
});
export const EditorSemanticHighlightingConfiguration = configurationRegistry.registerConfiguration<boolean | 'configuredByTheme'>({
	key: 'editor.semanticHighlighting.enabled',
	defaultValue: 'configuredByTheme',
	parse(value) {
		if (value === true || value === false || value === 'configuredByTheme') return value;
		throw new TypeError('editor.semanticHighlighting.enabled must be true, false, or configuredByTheme');
	},
});
configurationRegistry.registerConfiguration({
	key: 'editor.tabSize',
	defaultValue: EDITOR_MODEL_DEFAULTS.tabSize,
	parse: value => modelInteger(value, 'editor.tabSize'),
	setting: { title: 'Tab size', description: 'Set the number of columns represented by one tab.', valueType: 'number', minimum: 1, maximum: 100 },
});
configurationRegistry.registerConfiguration<number | 'tabSize'>({
	key: 'editor.indentSize',
	defaultValue: 'tabSize',
	parse: value => value === 'tabSize' ? value : modelInteger(value, 'editor.indentSize'),
});
for (const [key, defaultValue] of [
	['editor.insertSpaces', EDITOR_MODEL_DEFAULTS.insertSpaces],
	['editor.detectIndentation', EDITOR_MODEL_DEFAULTS.detectIndentation],
	['editor.trimAutoWhitespace', EDITOR_MODEL_DEFAULTS.trimAutoWhitespace],
	['editor.largeFileOptimizations', EDITOR_MODEL_DEFAULTS.largeFileOptimizations],
	['editor.bracketPairColorization.enabled', EDITOR_MODEL_DEFAULTS.bracketPairColorizationOptions.enabled],
	['editor.bracketPairColorization.independentColorPoolPerBracketType', EDITOR_MODEL_DEFAULTS.bracketPairColorizationOptions.independentColorPoolPerBracketType],
] as const) {
	configurationRegistry.registerConfiguration({
		key,
		defaultValue,
		parse: value => modelBoolean(value, key),
	});
}
configurationRegistry.registerConfiguration<'auto' | '\n' | '\r\n'>({
	key: 'files.eol',
	defaultValue: 'auto',
	parse(value) {
		if (value === 'auto' || value === '\n' || value === '\r\n') return value;
		throw new TypeError('files.eol must be auto, LF, or CRLF');
	},
});
configurationRegistry.registerConfiguration({
	key: 'files.restoreUndoStack',
	defaultValue: true,
	parse: value => modelBoolean(value, 'files.restoreUndoStack'),
});

function modelBoolean(value: unknown, key: string): boolean {
	if (typeof value !== 'boolean') throw new TypeError(`${key} must be boolean`);
	return value;
}

function modelInteger(value: unknown, key: string): number {
	if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 100) {
		throw new RangeError(`${key} must be an integer between 1 and 100`);
	}
	return value as number;
}
