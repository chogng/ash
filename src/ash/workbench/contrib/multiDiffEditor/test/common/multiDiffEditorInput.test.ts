import { editorFactoryRegistry } from '../../../../common/editor.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { EditorPaneMatch } from '../../../../browser/parts/editor/editorPane.js';
import { createMultiDiffEditorInput, isMultiDiffEditorInput, matchMultiDiffEditor, multiDiffEditorItemKey, MULTI_DIFF_EDITOR_ID } from '../../browser/multiDiffEditorInput.js';

test('Stanza multi-diff inputs keep one caller-owned tab identity and ordered comparisons', () => {
	const source = URI.parse('ash-multi-diff:/scm/working?revision=7');
	const firstFile = { resource: URI.parse('file:///workspace/src/first.ts'), label: 'first.ts' };
	const input = createMultiDiffEditorInput(source, [
		{
			label: 'src/first.ts',
			original: { resource: URI.parse('git-change:/first/original'), label: 'first.ts (Index)' },
			modified: { resource: URI.parse('git-change:/first/modified'), label: 'first.ts (Working Tree)' },
			goToFile: firstFile,
		},
		{
			label: 'src/second.ts',
			original: { resource: URI.parse('git-change:/second/original'), label: 'second.ts (Index)' },
			modified: { resource: URI.parse('git-change:/second/modified'), label: 'second.ts (Working Tree)' },
		},
	], 'Changes');

	assert.equal(MULTI_DIFF_EDITOR_ID, 'stanza.editor.multiDiff');
	assert.equal(input.resource, source);
	assert.equal(input.readOnly, false);
	assert.deepEqual(input.items.map((item) => item.label), ['src/first.ts', 'src/second.ts']);
	assert.equal(input.items[0]!.goToFile, firstFile);
	assert.equal(input.items[1]!.goToFile, undefined);
	assert.equal(matchMultiDiffEditor(input), EditorPaneMatch.Default);
});

test('Live SCM restoration keeps the source identity while independent comparisons keep their text', () => {
	const resource = URI.parse('ash-scm://ash.git/repo?scope=changes');
	const source = { kind: 'external', providerId: 'ash.git', repositoryId: 'repo', label: 'Changes' } as const;
	const item = {
		label: 'file.txt',
		original: { resource: URI.parse('git-change:/original'), initialText: 'base text', readOnly: true },
		modified: { resource: URI.parse('git-change:/modified'), initialText: 'working text', readOnly: true },
	};
	const input = createMultiDiffEditorInput(resource, [item], 'Changes', source);
	const serialized = JSON.stringify(editorFactoryRegistry.serialize(input));
	assert.ok(!serialized.includes('base text') && !serialized.includes('working text'));
	const restored = editorFactoryRegistry.deserialize(JSON.parse(serialized));
	assert.ok(isMultiDiffEditorInput(restored));
	assert.equal(restored.items.length, 0);
	assert.equal(restored.resource.toString(), resource.toString());
	assert.deepEqual(restored.source, source);
	assert.deepEqual(input.toUntyped!().items, []);
	assert.equal(input.items[0].modified.initialText, 'working text');
	for (const other of [
		createMultiDiffEditorInput(resource, [item], 'Snapshot', { kind: 'snapshot', label: 'Snapshot' }),
		createMultiDiffEditorInput(resource, [item], 'Other', { ...source, providerId: 'other' }),
		createMultiDiffEditorInput(resource, [{ ...item, modified: { resource: URI.file('/file.txt') } }], 'Editable', source),
	]) {
		const reopened = editorFactoryRegistry.deserialize(editorFactoryRegistry.serialize(other));
		assert.ok(isMultiDiffEditorInput(reopened));
		assert.equal(reopened.items[0].original.initialText, 'base text');
	}
});

test('Stanza multi-diff inputs reject duplicate comparisons', () => {
	const item = {
		label: 'src/first.ts',
		original: { resource: URI.parse('git-change:/first/original') },
		modified: { resource: URI.parse('git-change:/first/modified') },
	};
	assert.throws(
		() => createMultiDiffEditorInput(URI.parse('ash-multi-diff:/duplicates'), [item, item], 'Changes'),
		/Duplicate multi-diff comparison/,
	);
});

test('Source-provided identities survive revisions while captured comparisons stay distinct', () => {
	const first = {
		id: 'repo:file.ts', label: 'file.ts',
		original: { resource: URI.parse('git-change:/file.ts?revision=1&side=original') },
		modified: { resource: URI.parse('git-change:/file.ts?revision=1&side=modified') },
	};
	const second = { ...first, modified: { resource: URI.parse('git-change:/file.ts?revision=2&side=modified') } };
	assert.equal(multiDiffEditorItemKey(first), multiDiffEditorItemKey(second));
	const capturedFirst = { ...first, id: undefined };
	const capturedSecond = { ...second, id: undefined };
	assert.notEqual(multiDiffEditorItemKey(capturedFirst), multiDiffEditorItemKey(capturedSecond));
	assert.equal(createMultiDiffEditorInput(URI.parse('ash-multi-diff:/snapshot'), [capturedFirst, capturedSecond], 'Comparisons').items.length, 2);
});

test('binary metadata survives serialization and never makes a comparison writable', () => {
	const binary = { label: 'image.bin', binary: true, original: { resource: URI.parse('snapshot:/image.bin') }, modified: { resource: URI.file('/workspace/image.bin') } };
	const input = createMultiDiffEditorInput(URI.parse('ash-multi-diff:/binary'), [binary], 'Binary review');
	const restored = editorFactoryRegistry.deserialize(JSON.parse(JSON.stringify(editorFactoryRegistry.serialize(input))));
	assert.ok(isMultiDiffEditorInput(restored));
	assert.deepEqual([restored.readOnly, restored.items[0].binary, restored.items[0].modified.resource.toString()], [true, true, binary.modified.resource.toString()]);
	assert.throws(() => createMultiDiffEditorInput(input.resource, [{ ...binary, binary: 'yes' as unknown as boolean }], input.label), /binary state must be boolean/);
});

test('restored comparisons retain disabled file capabilities and reject corrupted context values', () => {
	const input = createMultiDiffEditorInput(URI.parse('ash-multi-diff:/capture'), [{
		label: 'file.ts', original: { resource: URI.parse('snapshot:/before') }, modified: { resource: URI.parse('snapshot:/after') },
		contextKeys: { 'sessions.changesCanPreview': false },
	}], 'Capture');
	const serialized = JSON.parse(JSON.stringify(editorFactoryRegistry.serialize(input)));
	const restored = editorFactoryRegistry.deserialize(serialized);
	assert.ok(isMultiDiffEditorInput(restored));
	assert.deepEqual(restored.items[0]!.contextKeys, { 'sessions.changesCanPreview': false });
	serialized.value.items[0].contextKeys['sessions.changesCanPreview'] = 'true';
	assert.throws(() => editorFactoryRegistry.deserialize(serialized), /Invalid multi-diff context keys/u);
});

test('an omitted comparison keeps its explanation and read-only state after reopening', () => {
	const item = {
		label: 'large.txt',
		original: { resource: URI.parse('snapshot:/large.txt') },
		modified: { resource: URI.file('/workspace/large.txt') },
		unavailableMessage: 'Preview omitted because of the size limit.',
	};
	const input = createMultiDiffEditorInput(URI.parse('ash-multi-diff:/partial'), [item], 'Changes');
	const restored = editorFactoryRegistry.deserialize(JSON.parse(JSON.stringify(editorFactoryRegistry.serialize(input))));
	assert.ok(isMultiDiffEditorInput(restored));
	assert.equal(restored.readOnly, true);
	assert.equal(restored.items[0].unavailableMessage, item.unavailableMessage);
});

test('restores file list paths and line statistics independently of decorated diff labels', () => {
	const fileList = {
		path: 'src/nested/file.ts', originalPath: 'old/file.ts', status: 'renamed' as const, group: { id: 'repository', label: 'Repository 1' }, statistics: { additions: 2, deletions: 0 },
	};
	const input = createMultiDiffEditorInput(URI.parse('ash-multi-diff:/grouped'), [{
		label: 'Repository: src/nested/file.ts (mode 100644 → 100755)',
		original: { resource: URI.parse('snapshot:/before') }, modified: { resource: URI.parse('snapshot:/after') }, fileList,
	}], 'Changes');
	const serialized = JSON.parse(JSON.stringify(editorFactoryRegistry.serialize(input)));
	const restored = editorFactoryRegistry.deserialize(serialized);
	assert.ok(isMultiDiffEditorInput(restored));
	assert.deepEqual(restored.items[0].fileList, fileList);
	serialized.value.items[0].fileList.status = 'invalid';
	assert.throws(() => editorFactoryRegistry.deserialize(serialized), /Invalid multi-diff file list entry/u);
	delete serialized.value.items[0].fileList.status;
	serialized.value.items[0].fileList.statistics.deletions = -1;
	assert.throws(() => editorFactoryRegistry.deserialize(serialized), /Invalid multi-diff file list entry/u);
	delete serialized.value.items[0].fileList.statistics;
	serialized.value.items[0].fileList.originalPath = '/absolute/path';
	assert.throws(() => editorFactoryRegistry.deserialize(serialized), /Invalid multi-diff file list entry/u);
	delete serialized.value.items[0].fileList.originalPath;
	const legacy = editorFactoryRegistry.deserialize(serialized);
	assert.ok(isMultiDiffEditorInput(legacy));
	assert.equal(legacy.items[0].fileList?.statistics, undefined);
	serialized.value.items[0].fileList.path = '../outside';
	assert.throws(() => editorFactoryRegistry.deserialize(serialized), /Invalid multi-diff file list entry/u);
});
