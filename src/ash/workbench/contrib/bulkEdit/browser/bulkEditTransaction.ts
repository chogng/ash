import type { URI } from '../../../../base/common/uri.js';
import type { TextEdit } from '../../../../editor/common/languages.js';

/** Text replacements for one exact resource snapshot. */
export interface TextDocumentStep {
	readonly kind: 'textDocument';
	readonly resource: URI;
	/** Optional model version used to reject stale edits for an open document. */
	readonly version?: number;
	/** Optional exact content baseline used to reject stale closed or cross-process resources. */
	readonly expectedText?: string;
	readonly edits: readonly TextEdit[];
}

export type ExistingTargetBehavior = 'error' | 'overwrite' | 'ignore';
export type MissingTargetBehavior = 'error' | 'ignore';
export type DeleteMode = 'fileOrEmptyDirectory' | 'recursive';

export interface CreateFileStep {
	readonly contents?: string;
	readonly kind: 'create';
	readonly resource: URI;
	readonly existing: ExistingTargetBehavior;
}

export interface RenameFileStep {
	readonly kind: 'rename';
	readonly source: URI;
	readonly target: URI;
	readonly existing: ExistingTargetBehavior;
}

export interface DeleteFileStep {
	readonly kind: 'delete';
	readonly resource: URI;
	readonly missing: MissingTargetBehavior;
	readonly mode: DeleteMode;
}

export type BulkEditStep = TextDocumentStep | CreateFileStep | RenameFileStep | DeleteFileStep;

/** Ordered steps used by preflight, preview and commit. */
export interface BulkEditTransaction {
	readonly entries: readonly BulkEditStep[];
}

export function normalizeTransaction(edit: BulkEditTransaction): BulkEditTransaction {
	if (!edit || typeof edit !== 'object' || !Array.isArray(edit.entries)) throw new TypeError('Bulk edit edit must contain ordered entries');
	const entries = edit.entries.map(entry => {
		if (!entry || typeof entry !== 'object') throw new TypeError('Bulk edit edit entry must be an object');
		switch (entry.kind) {
			case 'textDocument':
				if (!entry.resource || !Array.isArray(entry.edits)) throw new TypeError('Document edit requires a resource and text edits');
				if (entry.version !== undefined && (!Number.isSafeInteger(entry.version) || entry.version < 1)) throw new RangeError('Document edit version must be a positive safe integer');
				if (entry.expectedText !== undefined && typeof entry.expectedText !== 'string') throw new TypeError('Document edit expected text must be text');
				return Object.freeze({ kind: entry.kind, resource: entry.resource, ...(entry.version !== undefined ? { version: entry.version } : {}), ...(entry.expectedText !== undefined ? { expectedText: entry.expectedText } : {}), edits: Object.freeze([...entry.edits]) });
			case 'create':
				if (entry.contents !== undefined && typeof entry.contents !== 'string') throw new TypeError('Workspace create contents must be text');
				return Object.freeze({ kind: entry.kind, resource: requireResource(entry.resource, 'create target'), existing: existingBehavior(entry.existing), ...(entry.contents !== undefined ? { contents: entry.contents } : {}) });
			case 'rename':
				return Object.freeze({ kind: entry.kind, source: requireResource(entry.source, 'rename source'), target: requireResource(entry.target, 'rename target'), existing: existingBehavior(entry.existing) });
			case 'delete':
				if (entry.missing !== 'error' && entry.missing !== 'ignore') throw new TypeError('Delete missing-target behavior is invalid');
				if (entry.mode !== 'fileOrEmptyDirectory' && entry.mode !== 'recursive') throw new TypeError('Delete mode is invalid');
				return Object.freeze({ kind: entry.kind, resource: requireResource(entry.resource, 'delete target'), missing: entry.missing, mode: entry.mode });
			default:
				throw new TypeError('Bulk edit edit entry kind is invalid');
		}
	});
	return Object.freeze({ entries: Object.freeze(entries) });
}

function requireResource(resource: URI, name: string): URI {
	if (!resource || typeof resource.toString !== 'function') throw new TypeError(`Bulk edit ${name} requires a resource`);
	return resource;
}

function existingBehavior(value: ExistingTargetBehavior): ExistingTargetBehavior {
	if (value !== 'error' && value !== 'overwrite' && value !== 'ignore') throw new TypeError('Bulk edit existing-target behavior is invalid');
	return value;
}
