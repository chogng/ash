import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { isPackagePath, validateDevelopmentManifest } from '../../common/extensionValidator.js';

suite('Extension development manifest', () => {
	const manifest = { schemaVersion: 1, id: 'local/example', version: '1.0.0' };

	test('accepts the workspace itself and nested package paths', () => {
		for (const path of ['.', 'extension', 'packages/示例 1']) assert.ok(isPackagePath(path));
		for (const path of ['..', '../dir', 'x/./y', 'x//y', 'x\\y', '/a', 'C:/a', 'a'.repeat(4097)]) {
			assert.ok(!isPackagePath(path));
		}
	});

	test('reports MCP contributions and accepts all requested windows', () => {
		assert.deepEqual(validateDevelopmentManifest(manifest, ['agents', 'ide']), { id: manifest.id, hasMcpServers: false });
		const both = { ...manifest, uiTargets: ['ide', 'agents'], contributions: { mcpServers: [{ id: 'example' }] } };
		assert.deepEqual(validateDevelopmentManifest(both, ['agents', 'ide']), { id: manifest.id, hasMcpServers: true });
		assert.equal(validateDevelopmentManifest(both, ['ide']).id, manifest.id);
	});

	test('rejects incompatible, unknown and repeated targets and non-local schemas', () => {
		for (const uiTargets of [[], 'ide', ['agents'], ['ide', 'ide'], ['ide', 'other']]) {
			assert.throws(() => validateDevelopmentManifest({ ...manifest, uiTargets }, ['ide']));
		}
		assert.throws(() => validateDevelopmentManifest({ ...manifest, uiTargets: ['ide'] }, ['agents', 'ide']));
		assert.throws(() => validateDevelopmentManifest({ ...manifest, schemaVersion: 2 }, ['agents']));
		assert.throws(() => validateDevelopmentManifest(null, ['agents']));
	});
});
