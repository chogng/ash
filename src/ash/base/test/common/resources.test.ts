import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import { ResourceMap, ResourceSet } from '../../common/map.js';
import {
	ExtUri,
	basename,
	basenameOrAuthority,
	extUri,
	DataUri,
	ResourcePathCasing,
	dirname,
} from '../../common/resources.js';
import { URI } from '../../common/uri.js';

const caseInsensitiveExtUri = new ExtUri(
	() => ResourcePathCasing.Insensitive,
);

test('DataUri reads encoded metadata without consuming the payload', () => {
	const resource = URI.parse('data:text/typescript;label:Demo%20File.ts;description:Part%3BOne;base64,AA');

	assert.deepEqual([...DataUri.parseMetaData(resource)], [
		[DataUri.META_DATA_MIME, 'text/typescript'],
		[DataUri.META_DATA_LABEL, 'Demo File.ts'],
		['description', 'Part;One'],
	]);
	assert.deepEqual([...DataUri.parseMetaData(URI.parse('data:text/plain,content'))], [
		[DataUri.META_DATA_MIME, 'text/plain'],
	]);
});

test('ExtUri preserves fragments unless explicitly ignored', () => {
	const firstAnchor = URI.parse('ash://workspace/item?rev=2#anchor=1');
	const secondAnchor = URI.parse('ash://workspace/item?rev=2#anchor=2');

	assert.equal(extUri.isEqual(firstAnchor, secondAnchor), false);
	assert.equal(
		extUri.isEqualIgnoringFragment(firstAnchor, secondAnchor),
		true,
	);
});

test('ExtUri retains query revisions', () => {
	const first = URI.parse('ash://workspace/item?rev=1#anchor');
	const second = URI.parse('ash://workspace/item?rev=2#anchor');

	assert.equal(extUri.isEqualIgnoringFragment(first, second), false);
});

test('ExtUri normalizes URI spelling under an explicit casing policy', () => {
	const first = URI.parse('file:///C:/Folder/%69tem.txt');
	const second = URI.parse('FILE:///c:/folder/Item.txt');

	assert.equal(extUri.isEqual(first, second), false);
	assert.equal(caseInsensitiveExtUri.isEqual(first, second), true);
});

test('ExtUri compares URI parents at path segment boundaries', () => {
	const root = URI.parse('ash://workspace/project');
	const child = URI.parse('ash://workspace/project/src/file.ts');

	assert.equal(extUri.isEqualOrParent(child, root), true);
	assert.equal(extUri.isEqualOrParent(root, child), false);
	assert.equal(extUri.isEqualOrParent(URI.parse('ash://workspace/project-next/file.ts'), root), false);
	assert.equal(extUri.isEqualOrParent(URI.parse('ash://other/project/file.ts'), root), false);
	assert.equal(extUri.isEqualOrParent(child, URI.parse('file:///project')), false);
	assert.equal(extUri.isEqualOrParent(child, URI.parse('ash://workspace/project/')), true);
});

test('ExtUri applies URI identity and casing rules to parent paths', () => {
	const root = URI.parse('ash://workspace/Project?revision=1#anchor');
	const child = URI.parse('ash://workspace/Project/src/file.ts?revision=1#anchor');

	assert.equal(extUri.isEqualOrParent(child, root), true);
	assert.equal(extUri.isEqualOrParent(child.with({ fragment: 'other' }), root), false);
	assert.equal(extUri.isEqualOrParent(child.with({ fragment: 'other' }), root, true), true);
	assert.equal(extUri.isEqualOrParent(child.with({ query: 'revision=2' }), root), false);
	assert.equal(extUri.isEqualOrParent(URI.parse('ash://workspace/project/src/file.ts?revision=1#anchor'), root), false);
	assert.equal(caseInsensitiveExtUri.isEqualOrParent(URI.parse('ash://workspace/project/src/file.ts?revision=1#anchor'), root), true);
	assert.equal(extUri.isEqualOrParent(URI.parse('ash://workspace/Project%2Fsrc/file.ts?revision=1#anchor'), root), false);
	assert.equal(caseInsensitiveExtUri.isEqual(URI.parse('ash://workspace/a%2Fb'), URI.parse('ash://workspace/a/b')), false);
});

test('dirname keeps an escaped slash inside its filename', () => {
	const resource = URI.parse('ash://workspace/project/a%2Fb.txt');
	assert.equal(dirname(resource).toString(), 'ash://workspace/project');
	assert.equal(dirname(URI.parse('ash://workspace/project/')).toString(), 'ash://workspace/');
});

test('dirname preserves POSIX filename backslashes and Windows drive roots on every renderer OS', () => {
	assert.deepEqual([
		dirname(URI.parse('file:///work/part%5Cname.txt')).toString(),
		dirname(URI.parse('file:///C:/part.txt')).toString(),
		dirname(URI.parse('file:///C:/')).toString(),
		dirname(URI.parse('file:///C:/folder/part.txt')).toString(),
	], ['file:///work', 'file:///C:/', 'file:///C:/', 'file:///C:/folder']);
});

test('basename decodes the final path segment after finding its boundary', () => {
	assert.equal(basename(URI.parse('ash://workspace/project/a%2Fb.txt')), 'a/b.txt');
	assert.equal(basename(URI.parse('ash://workspace/project/a%20b.txt/')), 'a b.txt');
});

test('basenameOrAuthority keeps a name for resources without a path segment', () => {
	assert.equal(basenameOrAuthority(URI.parse('ash://workspace/project/a%2Fb.txt')), 'a/b.txt');
	assert.equal(basenameOrAuthority(URI.parse('ash://workspace/')), 'workspace');
	assert.equal(basenameOrAuthority(URI.parse('ash-label:')), 'ash-label:');
});

test('ResourceMap uses exact URI identity by default', () => {
	const firstAnchor = URI.parse('ash://workspace/item#anchor=1');
	const secondAnchor = URI.parse('ash://workspace/item#anchor=2');
	const map = new ResourceMap<string>();

	map.set(firstAnchor, 'first');
	map.set(secondAnchor, 'second');

	assert.equal(map.size, 2);
	assert.equal(map.get(firstAnchor), 'first');
	assert.equal(map.get(secondAnchor), 'second');
});

test('ResourceMap and ResourceSet accept explicit content identity', () => {
	const firstAnchor = URI.parse('ash://workspace/item#anchor=1');
	const secondAnchor = URI.parse('ash://workspace/item#anchor=2');
	const toContentKey = extUri.getComparisonKeyIgnoringFragment.bind(extUri);
	const map = new ResourceMap<string>(toContentKey);
	const set = new ResourceSet(toContentKey);

	map.set(firstAnchor, 'open');
	set.add(firstAnchor).add(secondAnchor);

	assert.equal(map.get(secondAnchor), 'open');
	assert.equal(map.size, 1);
	assert.equal(set.size, 1);
});

test('filesystem comparisons resolve dot segments without merging escaped separators', () => {
	const root = URI.parse('file:///workspace/assets');
	const child = URI.parse('file:///workspace/assets/tmp/../a%2Fb?rev=1#L2');
	assert.equal(extUri.normalizePath(child).toString(), 'file:///workspace/assets/a%2Fb?rev=1#L2');
	assert.equal(extUri.isEqualOrParent(URI.parse('file:///workspace/assets/%2e%2e/private'), root), false);
});
