import type { DiffSnapshotAlignment } from '../../../../editor/common/diff/documentDiffProvider.js';
import { type IEditorFactoryRegistry, type IResourceEditorInput, editorFactoryRegistry, requireRecord, requireSerializedEditorInput, requireString } from '../../../common/editor.js';
import { URI } from '../../../../base/common/uri.js';
import { decodeBase64 } from '../../../../base/common/buffer.js';
import { inflate } from '../../../../base/browser/zip.js';
import { EditorPaneMatch } from '../../../browser/parts/editor/editorPane.js';

export const MULTI_DIFF_EDITOR_ID = 'stanza.editor.multiDiff';
export const MULTI_DIFF_EDITOR_CONTENT_TYPE = 'application/vnd.stanza.editor-multi-diff';

editorFactoryRegistry.registerStaticEditorSerializer({
	typeId: 'workbench.editorInput.multiDiff',
	canSerialize: isMultiDiffEditorInput,
	serialize: (input, registry) => {
		if (!isMultiDiffEditorInput(input)) throw new TypeError('Multi-diff serializer requires a multi-diff input');
		return serializeMultiDiffInput(input.toUntyped?.() ?? input, registry);
	},
	deserialize: (value, registry) => {
		const record = requireRecord(value, 'serialized multi-diff editor input');
		if (!Array.isArray(record.items)) throw new TypeError('Serialized multi-diff editor requires items');
		const items = record.items.map(item => {
			const entry = requireRecord(item, 'serialized multi-diff item');
			return {
				label: requireString(entry.label, 'serialized multi-diff item label'),
				...(entry.compressedTexts === undefined ? {} : { compressedTexts: entry.compressedTexts as CompressedTexts }),
				...(entry.patch === undefined ? {} : { patch: requireString(entry.patch, 'multi-diff patch') }),
				id: entry.id === undefined ? undefined : requireString(entry.id, 'multi-diff item identity'),
				original: registry.deserialize(requireSerializedEditorInput(entry.original, 'serialized multi-diff original input')),
				modified: registry.deserialize(requireSerializedEditorInput(entry.modified, 'serialized multi-diff modified input')),
				...(entry.binary === undefined ? {} : { binary: requireBinary(entry.binary) }),
				...(entry.unavailableMessage === undefined ? {} : { unavailableMessage: requireString(entry.unavailableMessage, 'multi-diff unavailable message') }),
				...(entry.goToFile === undefined ? {} : { goToFile: registry.deserialize(requireSerializedEditorInput(entry.goToFile, 'serialized multi-diff Open File input')) }),
				...(entry.actions === undefined ? {} : { actions: requireActions(entry.actions) }),
				// The input factory validates this metadata before publishing the comparisons.
				...(entry.contextKeys === undefined ? {} : { contextKeys: entry.contextKeys as Readonly<Record<string, boolean>> }),
				...(entry.fileList === undefined ? {} : { fileList: requireFileListEntry(entry.fileList) }),
			};
		});
		return createMultiDiffEditorInput(
			URI.parse(requireString(record.resource, 'serialized multi-diff resource')),
			items,
			requireString(record.label, 'serialized multi-diff label'),
			record.source === undefined ? undefined : requireMultiDiffSource(record.source),
		);
	},
});

/** Compare live inputs with their complete contents, even when only the source is persisted. */
export function serializeMultiDiffInput(input: MultiDiffEditorInput, registry: IEditorFactoryRegistry): unknown {
	return Object.freeze({
		resource: input.resource.toString(),
		label: input.label,
		items: Object.freeze(input.items.map(item => Object.freeze({
			label: item.label,
			...(item.compressedTexts === undefined ? {} : { compressedTexts: item.compressedTexts }),
			...(item.patch === undefined ? {} : { patch: item.patch }),
			...(item.id === undefined ? {} : { id: item.id }),
			original: registry.serialize(item.original),
			modified: registry.serialize(item.modified),
			...(item.binary === undefined ? {} : { binary: item.binary }),
			...(item.unavailableMessage === undefined ? {} : { unavailableMessage: item.unavailableMessage }),
			...(item.goToFile === undefined ? {} : { goToFile: registry.serialize(item.goToFile) }),
			...(item.actions === undefined ? {} : { actions: item.actions }),
			...(item.contextKeys === undefined ? {} : { contextKeys: item.contextKeys }),
			...(item.fileList === undefined ? {} : { fileList: item.fileList }),
		}))),
		...(input.source === undefined ? {} : { source: input.source }),
	});
}

export type MultiDiffEditorSource =
	| { readonly kind: 'snapshot'; readonly label: string; readonly repositoryId?: string; readonly actions?: readonly MultiDiffCommandAction[]; }
	| { readonly kind: 'external'; readonly providerId: string; readonly label: string; readonly repositoryId?: string; readonly branchName?: string; };

export interface MultiDiffCommandAction {
	readonly id: string; readonly label: string; readonly tooltip: string; readonly icon?: string;
	readonly command: string; readonly arguments: readonly unknown[]; readonly enabled?: boolean;
}

/** One base64-encoded zlib stream with two consecutive UTF-8 snapshots. */
interface CompressedTexts {
	readonly originalBytes: number;
	readonly modifiedBytes: number;
	readonly data: string;
}

export interface MultiDiffEditorInputItem {
	readonly compressedTexts?: CompressedTexts;
	/** Optional single-file unified patch for this exact read-only snapshot. */
	readonly patch?: string;
	/** Request-local hint. Restored editors recompute against their restored texts. */
	readonly alignment?: DiffSnapshotAlignment;
	readonly id?: string;
	readonly label: string;
	readonly binary?: boolean;
	/** A user-visible explanation for a file whose comparison contents were omitted. */
	readonly unavailableMessage?: string;
	readonly original: IResourceEditorInput;
	readonly modified: IResourceEditorInput;
	/** Resource opened by the per-file Open File action. Defaults to the modified side. */
	readonly goToFile?: IResourceEditorInput;
	readonly actions?: readonly MultiDiffCommandAction[];
	/** Provider capabilities are scoped to this file's toolbar. */
	readonly contextKeys?: Readonly<Record<string, boolean>>;
	/** Repository-relative paths and metadata for the file list and comparison header. */
	readonly fileList?: {
		readonly path: string;
		readonly originalPath?: string;
		readonly status?: 'added' | 'deleted' | 'modified' | 'renamed';
		readonly group?: { readonly id: string; readonly label: string; };
		readonly statistics?: { readonly additions: number; readonly deletions: number; };
	};
}

export interface MultiDiffEditorInput extends IResourceEditorInput {
	readonly contentType: typeof MULTI_DIFF_EDITOR_CONTENT_TYPE;
	toUntyped?(): MultiDiffEditorInput;
	readonly label: string;
	readonly items: readonly MultiDiffEditorInputItem[];
	readonly source?: MultiDiffEditorSource;
}

function requireCompressedTexts(item: MultiDiffEditorInputItem): CompressedTexts {
	const pair = item.compressedTexts!;
	if (!pair || item.binary || [item.original, item.modified].some(side => !side.readOnly || side.initialText !== undefined || side.initialBytes !== undefined)
		|| ![pair.originalBytes, pair.modifiedBytes].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 2 * 1024 * 1024)
		|| typeof pair.data !== 'string' || !pair.data.length || pair.data.length > 4 * 1024 * 1024) {
		throw new TypeError('Invalid compressed multi-diff texts');
	}
	return Object.freeze({ originalBytes: pair.originalBytes, modifiedBytes: pair.modifiedBytes, data: pair.data });
}

export async function resolveMultiDiffTexts(item: MultiDiffEditorInputItem, signal: AbortSignal): Promise<MultiDiffEditorInputItem> {
	if (!item.compressedTexts) return item;
	const { compressedTexts, ...metadata } = item;
	signal.throwIfAborted();
	const { data, originalBytes, modifiedBytes } = compressedTexts;
	const bytes = await inflate(new Blob([decodeBase64(data).buffer]), originalBytes + modifiedBytes, signal, 'deflate');
	signal.throwIfAborted();
	// The Git provider already stripped the encoding BOM. Preserve any literal one.
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	const original = decoder.decode(bytes.subarray(0, originalBytes));
	const modified = decoder.decode(bytes.subarray(originalBytes));
	if (original.includes('\0') || modified.includes('\0')) throw new TypeError('Invalid compressed multi-diff text');
	return { ...metadata, original: { ...item.original, initialText: original }, modified: { ...item.modified, initialText: modified } };
}

// Workbench history and workspace restore both reopen a live SCM source through
// its registered resolver. A standalone function avoids capturing the old items.
function restoreSource(this: MultiDiffEditorInput): MultiDiffEditorInput {
	return createMultiDiffEditorInput(this.resource, [], this.label, this.source);
}

/** Creates one Workbench tab containing an ordered collection of text comparisons. */
export function createMultiDiffEditorInput(resource: URI, items: readonly MultiDiffEditorInputItem[], label: string, source?: MultiDiffEditorSource): MultiDiffEditorInput {
	if (!resource || typeof resource.toString !== 'function') throw new TypeError('Multi-diff editor input requires a resource identity');
	if (!Array.isArray(items)) throw new TypeError('Multi-diff editor input requires comparisons');
	if (typeof label !== 'string' || label.trim().length === 0) throw new TypeError('Multi-diff editor label must be a non-empty string');
	if (source !== undefined) source = requireMultiDiffSource(source);
	const keys = new Set<string>();
	const normalizedItems = items.map((item) => {
		if (!item || typeof item !== 'object' || typeof item.label !== 'string' || item.label.trim().length === 0) {
			throw new TypeError('Multi-diff editor items require a non-empty label');
		}
		assertTextResourceInput(item.original, 'Multi-diff original input');
		assertTextResourceInput(item.modified, 'Multi-diff modified input');
		if (item.goToFile !== undefined) assertTextResourceInput(item.goToFile, 'Multi-diff Open File input');
		if (item.actions !== undefined) requireActions(item.actions);
		if (item.binary !== undefined) requireBinary(item.binary);
		const normalized = Object.freeze({
			label: item.label.trim(),
			...(item.compressedTexts === undefined ? {} : { compressedTexts: requireCompressedTexts(item) }),
			...(item.patch === undefined ? {} : { patch: requireString(item.patch, 'multi-diff patch') }),
			...(item.alignment === undefined ? {} : { alignment: item.alignment }),
			...(item.id === undefined ? {} : { id: requireString(item.id, 'multi-diff item identity') }),
			original: item.original,
			modified: item.modified,
			...(item.binary === undefined ? {} : { binary: item.binary }),
			...(item.unavailableMessage === undefined ? {} : { unavailableMessage: requireString(item.unavailableMessage, 'multi-diff unavailable message') }),
			...(item.goToFile ? { goToFile: item.goToFile } : {}),
			...(item.actions ? { actions: requireActions(item.actions) } : {}),
			...(item.contextKeys === undefined ? {} : { contextKeys: requireContextKeys(item.contextKeys) }),
			...(item.fileList === undefined ? {} : { fileList: requireFileListEntry(item.fileList) }),
		});
		const key = multiDiffEditorItemKey(normalized);
		if (keys.has(key)) throw new TypeError(`Duplicate multi-diff comparison '${normalized.label}'`);
		keys.add(key);
		return normalized;
	});
	const readOnly = normalizedItems.every(item => item.binary || item.unavailableMessage || item.modified.readOnly === true);
	const reloadable = readOnly && source?.kind === 'external' && resource.scheme === 'ash-scm' && resource.authority === source.providerId;
	return Object.freeze({
		resource,
		contentType: MULTI_DIFF_EDITOR_CONTENT_TYPE,
		items: Object.freeze(normalizedItems),
		label: label.trim(),
		readOnly,
		...(reloadable && normalizedItems.length ? { toUntyped: restoreSource } : {}),
		showBreadcrumbs: false,
		...(source ? { source } : {}),
	});
}

export function isMultiDiffEditorInput(input: IResourceEditorInput): input is MultiDiffEditorInput {
	return input.contentType === MULTI_DIFF_EDITOR_CONTENT_TYPE &&
		'items' in input &&
		Array.isArray(input.items) &&
		input.items.every((item) => isMultiDiffEditorInputItem(item));
}

export function matchMultiDiffEditor(input: IResourceEditorInput): EditorPaneMatch {
	return isMultiDiffEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None;
}

export function multiDiffEditorItemKey(item: MultiDiffEditorInputItem): string {
	if (item.id !== undefined) return item.id;
	return `${item.original.resource.toString()}\0${item.modified.resource.toString()}`;
}

function isMultiDiffEditorInputItem(value: unknown): value is MultiDiffEditorInputItem {
	return typeof value === 'object' && value !== null &&
		'label' in value && typeof value.label === 'string' && value.label.trim().length > 0 &&
		(!('patch' in value) || value.patch === undefined || typeof value.patch === 'string') &&
		'original' in value && isTextResourceInput(value.original) &&
		'modified' in value && isTextResourceInput(value.modified) &&
		(!('goToFile' in value) || value.goToFile === undefined || isTextResourceInput(value.goToFile)) &&
		(!('actions' in value) || value.actions === undefined || Array.isArray(value.actions)) &&
		(!('binary' in value) || value.binary === undefined || typeof value.binary === 'boolean') &&
		(!('unavailableMessage' in value) || value.unavailableMessage === undefined || typeof value.unavailableMessage === 'string' && value.unavailableMessage.trim().length > 0) &&
		(!('fileList' in value) || value.fileList === undefined || isFileListEntry(value.fileList));
}

function isFileListEntry(value: unknown): value is NonNullable<MultiDiffEditorInputItem['fileList']> {
	if (typeof value !== 'object' || value === null || !('path' in value) || !isRelativeFilePath(value.path)) return false;
	if ('originalPath' in value && value.originalPath !== undefined && !isRelativeFilePath(value.originalPath)) return false;
	if ('status' in value && value.status !== undefined && value.status !== 'added' && value.status !== 'deleted' && value.status !== 'modified' && value.status !== 'renamed') return false;
	if ('statistics' in value && value.statistics !== undefined && !isLineStatistics(value.statistics)) return false;
	if (!('group' in value) || value.group === undefined) return true;
	const group = value.group;
	return typeof group === 'object' && group !== null && 'id' in group && typeof group.id === 'string' && !!group.id
		&& 'label' in group && typeof group.label === 'string' && !!group.label;
}

function isRelativeFilePath(value: unknown): value is string {
	return typeof value === 'string' && value.split('/').every(segment => !!segment && segment !== '.' && segment !== '..');
}

function isLineStatistics(value: unknown): boolean {
	return typeof value === 'object' && value !== null && 'additions' in value && 'deletions' in value
		&& typeof value.additions === 'number' && Number.isSafeInteger(value.additions) && value.additions >= 0
		&& typeof value.deletions === 'number' && Number.isSafeInteger(value.deletions) && value.deletions >= 0;
}

function requireFileListEntry(value: unknown): NonNullable<MultiDiffEditorInputItem['fileList']> {
	if (!isFileListEntry(value)) throw new TypeError('Invalid multi-diff file list entry');
	return Object.freeze({
		path: value.path,
		...(value.originalPath === undefined ? {} : { originalPath: value.originalPath }),
		...(value.status === undefined ? {} : { status: value.status }),
		...(value.group ? { group: Object.freeze({ id: value.group.id, label: value.group.label }) } : {}),
		...(value.statistics ? { statistics: Object.freeze({ additions: value.statistics.additions, deletions: value.statistics.deletions }) } : {}),
	});
}

function requireBinary(value: unknown): boolean {
	if (typeof value !== 'boolean') throw new TypeError('Multi-diff binary state must be boolean');
	return value;
}

export function requireActions(value: unknown): readonly MultiDiffCommandAction[] {
	if (!Array.isArray(value) || value.length > 64) throw new TypeError('Invalid multi-diff actions');
	return Object.freeze(value.map(value => {
		const entry = requireRecord(value, 'multi-diff action');
		if (!Array.isArray(entry.arguments) || entry.arguments.length > 64 || (entry.enabled !== undefined && typeof entry.enabled !== 'boolean')) throw new TypeError('Invalid multi-diff action arguments');
		return Object.freeze({ id: requireString(entry.id, 'action id'), label: requireString(entry.label, 'action label'), tooltip: requireString(entry.tooltip, 'action tooltip'), command: requireString(entry.command, 'action command'), arguments: Object.freeze([...entry.arguments]), ...(entry.icon === undefined ? {} : { icon: requireString(entry.icon, 'action icon') }), ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }) });
	}));
}

function requireContextKeys(value: unknown): Readonly<Record<string, boolean>> {
	const record = requireRecord(value, 'multi-diff context keys');
	if (Object.keys(record).length > 64 || Object.entries(record).some(([key, flag]) => !key || key.length > 128 || typeof flag !== 'boolean')) {
		throw new TypeError('Invalid multi-diff context keys');
	}
	return Object.freeze({ ...record }) as Readonly<Record<string, boolean>>;
}

function requireMultiDiffSource(value: unknown): MultiDiffEditorSource {
	if (!value || typeof value !== 'object' || !('kind' in value)) throw new TypeError('Multi-diff source is invalid');
	const source = value as Partial<MultiDiffEditorSource>;
	// Persisted inputs from the former built-in provider reopen as captured comparisons.
	if ((value as { kind: string; }).kind === 'git' && 'scope' in value && typeof value.scope === 'string') return { kind: 'snapshot', label: value.scope };
	if (source.kind === 'snapshot' && typeof source.label === 'string' && source.label.length > 0 && (source.repositoryId === undefined || typeof source.repositoryId === 'string')) {
		return Object.freeze({
			kind: 'snapshot', label: source.label,
			...(source.repositoryId === undefined ? {} : { repositoryId: source.repositoryId }),
			...(source.actions === undefined ? {} : { actions: requireActions(source.actions) })
		});
	}
	if (source.kind === 'external' && typeof source.providerId === 'string' && source.providerId.length > 0 && typeof source.label === 'string' && source.label.length > 0 && (source.repositoryId === undefined || typeof source.repositoryId === 'string') && (source.branchName === undefined || typeof source.branchName === 'string')) {
		return freezeMultiDiffSource(source as MultiDiffEditorSource);
	}
	throw new TypeError('Multi-diff source is invalid');
}

function freezeMultiDiffSource(source: MultiDiffEditorSource): MultiDiffEditorSource {
	return Object.freeze({ ...source });
}

function assertTextResourceInput(value: unknown, owner: string): asserts value is IResourceEditorInput {
	if (!isTextResourceInput(value)) throw new TypeError(`${owner} requires an editor resource`);
}

function isTextResourceInput(value: unknown): value is IResourceEditorInput {
	return typeof value === 'object' && value !== null &&
		'resource' in value &&
		typeof (value as IResourceEditorInput).resource?.toString === 'function';
}
