import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { isPackagePath, validateDevelopmentManifest } from '../../common/extensionValidator.js';

suite('Extension development manifest', () => {
	const manifest = { id: 'local/example' };
	const plugin = (fields: object) => ({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'example', extensions: { 'io.github.chogng.ash': fields } });

	test('accepts the workspace itself and nested package paths', () => {
		for (const path of ['.', 'extension', 'packages/示例 1']) assert.ok(isPackagePath(path));
		for (const path of ['..', '../dir', 'x/./y', 'x//y', 'x\\y', '/a', 'C:/a', 'a'.repeat(4097)]) {
			assert.ok(!isPackagePath(path));
		}
	});

	test('accepts all requested windows', () => {
		assert.deepEqual(validateDevelopmentManifest(plugin(manifest), ['agents', 'ide']), { id: manifest.id });
		const both = { ...manifest, uiTargets: ['ide', 'agents'] };
		assert.deepEqual(validateDevelopmentManifest(plugin(both), ['agents', 'ide']), { id: manifest.id });
		assert.equal(validateDevelopmentManifest(plugin(both), ['ide']).id, manifest.id);
	});

	test('rejects incompatible, unknown and repeated targets and non-local schemas', () => {
		for (const uiTargets of [[], 'ide', ['agents'], ['ide', 'ide'], ['ide', 'other']]) {
			assert.throws(() => validateDevelopmentManifest(plugin({ ...manifest, uiTargets }), ['ide']));
		}
		assert.throws(() => validateDevelopmentManifest(plugin({ ...manifest, uiTargets: ['ide'] }), ['agents', 'ide']));
		assert.throws(() => validateDevelopmentManifest({ ...plugin(manifest), $schema: 'unknown' }, ['agents']));
		assert.throws(() => validateDevelopmentManifest(null, ['agents']));
	});
});
