import { getKeybindingLabel, getKeybindingLabelParts, KeybindingLabelStyle } from '../../../../base/common/keybindingLabels.js';
import { Keybinding, logicalKey, physicalKey, type KeybindingChord, type KeybindingModifiers, type ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Event } from '../../../../base/common/event.js';
import { EditorExtensionsRegistry } from '../../../../editor/browser/editorExtensions.js';
import { localize } from '../../../../nls.js';
import { commandActionLabel } from '../../../../platform/action/common/action.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ResolvedKeybindingItem } from '../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import type { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { GOTO_NEXT_CHANGE, GOTO_PREVIOUS_CHANGE } from '../../../../workbench/browser/parts/editor/diffEditorCommands.js';
import { IsSessionsWindowContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { AgentWindowModeContext, SessionsEditorToolContext, SessionsSidebarFocusContext } from '../../../common/contextkeys.js';
import { OPEN_SESSION_FILE_COMMAND_ID } from '../../../common/sessionCommands.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { NEW_UNTITLED_FILE_COMMAND_ID } from '../../../../workbench/contrib/files/browser/fileConstants.js';
import { ScreenshotCommandId } from '../../../../workbench/contrib/screenshotTool/common/constants.js';
import { NewSessionPickersAvailableContext } from '../../../../workbench/contrib/sessions/browser/chat/newChatPickerKeybinding.js';
import { findKeybindingRemoval, getKeybindingCommandLabelProvider } from '../../../../workbench/services/preferences/browser/keybindingsEditorModel.js';
import { artifactCanvasShortcutKeys, artifactCanvasVectorShortcutKeys } from '../../artifact/browser/artifactCanvasShortcutKeys.js';

interface ShortcutRule {
	readonly id: string;
	readonly item: ResolvedKeybindingItem;
	readonly removal?: ResolvedKeybindingItem;
}

interface Shortcut {
	readonly id: string;
	readonly rules?: readonly ShortcutRule[];
	readonly keywords?: readonly string[];
	readonly title: string;
	readonly bindings: readonly ResolvedKeybinding[];
}

export type ShortcutArea = 'general' | 'browser' | 'debug' | 'diff' | 'apps' | 'agent';

interface ShortcutGroup {
	readonly id: ShortcutGroupId;
	readonly area: ShortcutArea;
	readonly title: string;
	readonly shortcuts: readonly Shortcut[];
}

const modifierSymbols: Readonly<Record<string, string>> = { '⌃': 'ctrl', '⇧': 'shift', '⌥': 'alt', '⌘': 'cmd' };

export function filterSessionsKeyboardShortcutGroups(groups: readonly ShortcutGroup[], search: string, keybindings: IKeybindingService): readonly ShortcutGroup[] {
	const query = search.trim().toLocaleLowerCase();
	if (!query) return groups;

	const matches = createShortcutMatcher(query, keybindings);
	return groups.map(group => ({
		...group,
		shortcuts: group.shortcuts.filter(shortcut => matches([group.title, shortcut.title, shortcut.id, ...shortcut.keywords ?? []], shortcut.bindings)),
	})).filter(group => group.shortcuts.length > 0);
}

export function createShortcutMatcher(search: string, keybindings: IKeybindingService) {
	const query = search.trim().toLocaleLowerCase();
	const terms = query.split(/\s+/u);
	const keyQuery = query
		.replace(/([⌃⇧⌥⌘])\s*\+?\s*(?=\S)/gu, (_match, symbol: string) => modifierSymbols[symbol] + '+')
		.replace(/\s*\+\s*/gu, '+');
	const parsed = keyQuery === '+'
		? keybindings.resolveKeybinding(Keybinding.single(logicalKey('+')))
		: keybindings.resolveUserBinding(keyQuery.replace(/\bpage\s+(up|down)\b/gu, 'page$1'));
	const queryChords = parsed && chordLabels(parsed);
	const matchesKeys = (binding: ResolvedKeybinding): boolean => {
		if (queryChords) {
			const chords = chordLabels(binding);
			return chords.some((_chord, start) => queryChords.every((chord, offset) => chords[start + offset] === chord));
		}
		return [KeybindingLabelStyle.UI, KeybindingLabelStyle.Aria, KeybindingLabelStyle.UserSettings].some(style =>
			getKeybindingLabel(binding, style).toLocaleLowerCase().includes(keyQuery));
	};

	return (labels: readonly string[], bindings: readonly ResolvedKeybinding[]): boolean => {
		const name = labels.join(' ').toLocaleLowerCase();
		return terms.every(term => name.includes(term)) || bindings.some(matchesKeys);
	};
}

function chordLabels(binding: ResolvedKeybinding): readonly string[] {
	return getKeybindingLabelParts(binding).map(part => part.ariaLabel.toLocaleLowerCase());
}

const groupAreas = {
	conversations: 'agent',
	newCode: 'agent',
	navigation: 'general',
	tools: 'general',
	files: 'general',
	terminal: 'general',
	browser: 'browser',
	debug: 'debug',
	diff: 'diff',
	designCanvas: 'apps',
	designLayers: 'apps',
	artifactCanvasVector: 'apps',
	artifactCanvasText: 'apps',
	designPrototype: 'apps',
	other: 'general',
} satisfies Record<string, ShortcutArea>;

type ShortcutGroupId = keyof typeof groupAreas;

const windowKeys = new Set([IsSessionsWindowContext.key]);

export function onDidChangeSessionsShortcuts(keybindings: IKeybindingService): Event<void> {
	return Event.any(keybindings.onDidUpdateKeybindings, CommandsRegistry.onDidChangeCommands);
}

// Grouping affects presentation only. Never require focus in a feature to discover its bindings.
function shortcutGroup(command: string, rule: ResolvedKeybindingItem): ShortcutGroupId {
	const keys = rule.when?.keys();
	if (command === ScreenshotCommandId) return 'tools';
	if (command === 'ash.sessions.togglePanel' || command.startsWith('workbench.action.terminal.')) return 'terminal';
	if (command === OPEN_SESSION_FILE_COMMAND_ID || command === NEW_UNTITLED_FILE_COMMAND_ID) return 'files';
	if (command.startsWith('workbench.action.browser.')) return 'browser';
	if (command.startsWith('workbench.action.debug.') || command.startsWith('editor.debug.')) return 'debug';
	if (command === GOTO_NEXT_CHANGE || command === GOTO_PREVIOUS_CHANGE) return 'diff';
	if (keys?.has('sessionsDesignLayersFocused')) return 'designLayers';
	if (keys?.has('sessionsDesignTextEditing')) return 'artifactCanvasText';
	if (keys?.has('sessionsDesignCanvasActive')) return 'designCanvas';
	if (keys?.has(NewSessionPickersAvailableContext.key)) return 'newCode';
	if (keys?.has(ChatContextKeys.inChatInput.key) || keys?.has(SessionsEditorToolContext.key) || command.startsWith('workbench.action.chat.')) return 'conversations';
	if (keys?.has(SessionsCodeEditorContext.key)) return 'files';
	if (keys?.has(AgentWindowModeContext.key)) return 'newCode';
	if (keys?.has(SessionsSidebarFocusContext.key) || keys?.has('sessionsProjectsListFocused') || keys?.has(IsSessionsWindowContext.key)) return 'navigation';
	return 'other';
}

// Keep replacements local to this window, except for the shared desktop snapshot shortcut.
function scopedDefault(item: ResolvedKeybindingItem): ResolvedKeybindingItem {
	if (item.command === ScreenshotCommandId || (item.when && ContextKeyExpr.requiresTruthyKeyFrom(item.when, windowKeys))) return item;
	const when = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), item.when);
	return new ResolvedKeybindingItem(item.resolvedKeybinding, item.command, item.commandArgs, when, true, item.extensionId, item.isBuiltinExtension, undefined, item.defaultKey);
}

function shortcutRules(command: string, items: readonly ResolvedKeybindingItem[]): ShortcutRule[] {
	const users = new Set(items.filter(rule => !rule.isDefault && !rule.isRemoval));
	const removals = items.filter(rule => rule.isRemoval);
	const rules: ShortcutRule[] = [];
	const defaults = new Set<string>();
	for (const original of items.filter(rule => rule.isDefault)) {
		// Dispatch variants of the same default share one editable rule.
		const origin = [original.defaultKey ?? bindingId(original.resolvedKeybinding!), original.when?.serialize()].join('/');
		if (defaults.has(origin)) continue;
		defaults.add(origin);
		const scoped = scopedDefault(original);
		const removal = findKeybindingRemoval(scoped, removals) ?? findKeybindingRemoval(original, removals);
		let item = scoped;
		if (removal) {
			// The editor writes a replacement immediately before its negative rule.
			const candidates = [...users].filter(rule => rule.userBinding!.entry.when === removal.userBinding!.entry.when);
			const replacement = candidates.find(rule => rule.userBinding!.index === removal.userBinding!.index - 1) ?? candidates[0];
			if (replacement) users.delete(replacement);
			item = replacement ?? new ResolvedKeybindingItem(undefined, command, original.commandArgs, removal.when, false, null, false, removal.userBinding);
		}
		rules.push({ id: encodeURIComponent(origin), item, removal: item.isRemoval ? undefined : removal });
	}
	for (const item of users) rules.push({ id: 'user.' + item.userBinding!.index, item });
	return rules;
}

export function getSessionsKeyboardShortcutGroups(keybindings: IKeybindingService, mode: 'effective' | 'settings' = 'effective'): readonly ShortcutGroup[] {
	const groups = new Map<ShortcutGroupId, Shortcut[]>(
		(Object.keys(groupAreas) as ShortcutGroupId[]).map(id => [id, []]),
	);
	const names: Record<ShortcutGroupId, string> = {
		conversations: localize('sessions.shortcuts.conversations', 'Sessions'),
		newCode: localize('sessions.shortcuts.newCodeConversation', 'New Code Session'),
		navigation: localize('sessions.shortcuts.navigation', 'Navigation and Layout'),
		tools: localize('sessions.settings.section.tools', 'Tools'),
		files: localize('sessions.files.title', 'Files'),
		terminal: localize('sessions.shortcuts.terminal', 'Terminal in Code'),
		browser: localize('sessions.shortcuts.browser', 'Browser'),
		debug: localize('sessions.shortcuts.debug', 'Debug'),
		diff: localize('sessions.shortcuts.diff', 'Diff'),
		designCanvas: localize('sessions.shortcuts.designCanvas', 'Design Canvas'),
		designLayers: localize('sessions.shortcuts.designLayers', 'Design Layers'),
		artifactCanvasVector: localize('sessions.shortcuts.artifactCanvasVector', 'Design Vector Editing'),
		artifactCanvasText: localize('sessions.shortcuts.artifactCanvasText', 'Design Text Editing'),
		designPrototype: localize('sessions.shortcuts.designPrototype', 'Design Prototype Preview'),
		other: localize('sessions.shortcuts.other', 'Other'),
	};

	const commands = CommandsRegistry.getCommands();
	const commandLabel = getKeybindingCommandLabelProvider(commands);
	const editorActions = new Map(Array.from(EditorExtensionsRegistry.getEditorActions(), action => [action.id, action]));
	const registered = new Map<string, ResolvedKeybindingItem[]>();
	for (const item of keybindings.getKeybindings()) {
		const command = item.isRemoval ? item.command?.slice(1) : item.command;
		if (!command || !item.resolvedKeybinding || !commands.has(command)) continue;
		if (item.when && ContextKeyExpr.requiresFalsyKeyFrom(item.when, windowKeys)) continue;
		let items = registered.get(command);
		if (!items) registered.set(command, items = []);
		items.push(item);
	}
	for (const [id, items] of registered) {
		const rules = shortcutRules(id, items);
		if (!rules.length) continue;
		const bindings = new Map<string, ResolvedKeybinding>();
		for (const { item } of rules) {
			if (item.resolvedKeybinding) bindings.set(bindingId(item.resolvedKeybinding), item.resolvedKeybinding);
		}
		if (!bindings.size && mode !== 'settings') continue;
		const metadata = commands.get(id)?.metadata;
		const action = editorActions.get(id);
		const title = action?.label ?? commandLabel(id);
		const keywords = new Set<string>();
		if (action) keywords.add(action.alias);
		for (const label of [metadata?.title, metadata?.description]) {
			if (!label) continue;
			keywords.add(commandActionLabel(label));
			if (typeof label !== 'string') keywords.add(label.original);
		}
		keywords.delete(title);
		const group = shortcutGroup(id, items.find(item => item.isDefault) ?? items[0]);
		groups.get(group)!.push({ id, title, keywords: [...keywords], bindings: [...bindings.values()], rules });
	}
	for (const shortcuts of groups.values()) shortcuts.sort((a, b) => a.title.localeCompare(b.title));

	for (const [group, id, title, chords] of widgetShortcuts()) {
		groups.get(group)!.push({ id, title, bindings: chords.map(chord => keybindings.resolveKeybinding(Keybinding.single(chord))) });
	}
	return [...groups].filter(([, shortcuts]) => shortcuts.length).map(([id, shortcuts]) => ({ id, area: groupAreas[id], title: names[id], shortcuts }));
}

function bindingId(binding: ResolvedKeybinding): string {
	return getKeybindingLabel(binding, KeybindingLabelStyle.UserSettings);
}

const primary = { primaryKey: true } as const;
const altShift = { altKey: true, shiftKey: true } as const;
const shift = { shiftKey: true } as const;
const arrows = ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'];

function keys(names: readonly string[], modifiers?: KeybindingModifiers): KeybindingChord[] {
	return names.map(name => logicalKey(name, modifiers));
}

function vectorKey(key: string, modifiers: KeybindingModifiers): KeybindingChord {
	return physicalKey(`Key${key.toUpperCase()}`, modifiers);
}

/** Feature operations handled by their widgets, outside the command keybinding registry. */
function widgetShortcuts(): readonly (readonly [ShortcutGroupId, string, string, readonly KeybindingChord[]])[] {
	return [
		['conversations', 'cancelDictation', localize('sessions.shortcuts.cancelDictation', 'Cancel active chat dictation'), keys(['Escape'])],
		['navigation', 'moveToolPane', localize('sessions.shortcuts.moveToolPane', 'Move a focused Code tool pane'), keys(arrows, altShift)],
		['designCanvas', 'addFrame', localize('sessions.shortcuts.addFrame', 'Add a frame'), keys([artifactCanvasShortcutKeys.addFrame])],
		['designCanvas', 'importImage', localize('sessions.shortcuts.importImage', 'Import an image'), keys([artifactCanvasShortcutKeys.importImage])],
		['designCanvas', 'selectTool', localize('sessions.shortcuts.selectTool', 'Switch to the selection tool'), keys([artifactCanvasShortcutKeys.selectTool])],
		['designCanvas', 'handTool', localize('sessions.shortcuts.handTool', 'Switch to the hand tool'), keys([artifactCanvasShortcutKeys.handTool])],
		['designCanvas', 'addRectangle', localize('sessions.shortcuts.addRectangle', 'Add a rectangle'), keys([artifactCanvasShortcutKeys.addRectangle])],
		['designCanvas', 'addEllipse', localize('sessions.shortcuts.addEllipse', 'Add an ellipse'), keys([artifactCanvasShortcutKeys.addEllipse])],
		['designCanvas', 'textTool', localize('sessions.shortcuts.textTool', 'Switch to the text tool'), keys([artifactCanvasShortcutKeys.textTool])],
		['designCanvas', 'penTool', localize('sessions.shortcuts.penTool', 'Switch to the pen tool'), keys([artifactCanvasShortcutKeys.penTool])],
		['designCanvas', 'zoomIn', localize('sessions.shortcuts.zoomIn', 'Zoom in'), keys([artifactCanvasShortcutKeys.zoomIn, artifactCanvasShortcutKeys.zoomInAlternate])],
		['designCanvas', 'zoomOut', localize('sessions.shortcuts.zoomOut', 'Zoom out'), keys([artifactCanvasShortcutKeys.zoomOut, artifactCanvasShortcutKeys.zoomOutAlternate])],
		['designCanvas', 'resetZoom', localize('sessions.shortcuts.resetZoom', 'Reset the canvas view'), keys([artifactCanvasShortcutKeys.resetZoom])],
		['designCanvas', 'pan', localize('sessions.shortcuts.pan', 'Pan the canvas with no selection'), keys(arrows)],
		['designLayers', 'group', localize('sessions.design.group', 'Group'), keys([artifactCanvasShortcutKeys.group])],
		['designLayers', 'ungroup', localize('sessions.design.ungroup', 'Ungroup'), keys([artifactCanvasShortcutKeys.ungroup])],
		['designLayers', 'addToSelection', localize('sessions.shortcuts.addToSelection', 'Add the next layer to the selection'), keys([artifactCanvasShortcutKeys.addToSelection])],
		['designLayers', 'nextLayer', localize('sessions.shortcuts.nextLayer', 'Select the next layer on the canvas'), keys(['Tab'])],
		['designLayers', 'previousLayer', localize('sessions.shortcuts.previousLayer', 'Select the previous layer on the canvas'), keys(['Tab'], shift)],
		['designLayers', 'deleteLayers', localize('sessions.shortcuts.deleteLayers', 'Delete selected layers'), keys(['Delete', 'Backspace'])],
		['designLayers', 'nudge', localize('sessions.shortcuts.nudge', 'Move selected layers by one pixel'), keys(arrows)],
		['designLayers', 'nudgeFar', localize('sessions.shortcuts.nudgeFar', 'Move selected layers by ten pixels'), keys(arrows, shift)],
		['designLayers', 'clearSelection', localize('sessions.shortcuts.clearSelection', 'Clear the canvas selection'), keys(['Escape'])],
		['artifactCanvasVector', 'vectorFlatten', localize('sessions.design.vectorFlatten', 'Flatten selection'), [vectorKey(artifactCanvasVectorShortcutKeys.flatten, altShift), vectorKey(artifactCanvasVectorShortcutKeys.transform, primary)]],
		['artifactCanvasVector', 'vectorOutline', localize('sessions.design.vectorOutline', 'Outline stroke'), [vectorKey(artifactCanvasVectorShortcutKeys.outline, { ...primary, altKey: true }), vectorKey(artifactCanvasVectorShortcutKeys.transform, { ...primary, shiftKey: true })]],
		['artifactCanvasVector', 'vectorUnion', localize('sessions.design.vectorUnion', 'Union selection'), [vectorKey(artifactCanvasVectorShortcutKeys.union, altShift)]],
		['artifactCanvasVector', 'vectorSubtract', localize('sessions.design.vectorSubtract', 'Subtract selection'), [vectorKey(artifactCanvasVectorShortcutKeys.subtract, altShift)]],
		['artifactCanvasVector', 'vectorIntersect', localize('sessions.design.vectorIntersect', 'Intersect selection'), [vectorKey(artifactCanvasVectorShortcutKeys.intersect, altShift)]],
		['artifactCanvasVector', 'vectorExclude', localize('sessions.design.vectorExclude', 'Exclude selection'), [vectorKey(artifactCanvasVectorShortcutKeys.exclude, altShift)]],
		['artifactCanvasVector', 'editVector', localize('sessions.shortcuts.editVector', 'Toggle editing for the selected path'), keys(['Enter'])],
		['artifactCanvasVector', 'paintRegions', localize('sessions.shortcuts.paintRegions', 'Toggle painting vector regions'), [physicalKey(artifactCanvasVectorShortcutKeys.paintRegions, shift)]],
		['artifactCanvasVector', 'finishBranch', localize('sessions.shortcuts.finishBranch', 'Finish drawing a pen branch'), keys(['Enter', 'Escape'])],
		['artifactCanvasVector', 'deletePoints', localize('sessions.shortcuts.deletePoints', 'Delete selected vector nodes, width points, or gradient stops'), keys(['Delete', 'Backspace'])],
		['artifactCanvasVector', 'vectorHeal', localize('sessions.design.vectorHeal', 'Delete and heal'), keys(['Delete', 'Backspace'], shift)],
		['artifactCanvasVector', 'movePoints', localize('sessions.shortcuts.movePoints', 'Move selected vector nodes, gradient stops, or blur endpoints'), keys(arrows)],
		['artifactCanvasVector', 'movePointsFar', localize('sessions.shortcuts.movePointsFar', 'Move nodes, stops, or endpoints in larger steps'), keys(arrows, shift)],
		['artifactCanvasVector', 'switchBlurEndpoint', localize('sessions.shortcuts.switchBlurEndpoint', 'Switch the progressive blur endpoint'), keys(['Enter'])],
		['artifactCanvasVector', 'applyOffset', localize('sessions.shortcuts.applyOffset', 'Apply the offset preview'), keys(['Enter'])],
		['artifactCanvasVector', 'exitVectorEditing', localize('sessions.shortcuts.exitVectorEditing', 'Exit vector, gradient, or blur editing'), keys(['Escape'])],
		['artifactCanvasText', 'editText', localize('sessions.shortcuts.editText', 'Edit the selected text layer'), keys(['Enter', 'F2'])],
		['artifactCanvasText', 'finishText', localize('sessions.shortcuts.finishText', 'Finish editing text'), [logicalKey('Escape'), logicalKey('Enter', primary)]],
		['designPrototype', 'scrollPrototype', localize('sessions.shortcuts.scrollPrototype', 'Scroll the prototype preview'), keys(arrows)],
		['designPrototype', 'scrollPrototypePage', localize('sessions.shortcuts.scrollPrototypePage', 'Scroll the prototype preview by a page'), keys(['PageUp', 'PageDown'])],
		['designPrototype', 'scrollPrototypeEdge', localize('sessions.shortcuts.scrollPrototypeEdge', 'Jump to the start or end of the scroll region'), keys(['Home', 'End'])],
	];
}
