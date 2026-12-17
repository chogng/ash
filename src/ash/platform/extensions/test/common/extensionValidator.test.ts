import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { isPackagePath, validateDevelopmentManifest } from '../../common/extensionValidator.js';

suite('Extension development manifest', () => {
	const manifest = { id: 'local/example' };
	const plugin = (fields: object) => ({ $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json', name: 'example', extensions: { 'io.github.chogng.ash': fields } });

	test('accepts the workspace itself and nested package paths', () => {
		for (const path of ['.', 'extension', 'packages/示例 1']) assert.ok(isPackagePath(path));
		for (const path of ['..', '../dir', 'x/./y', 'x//y', 'x\\y', '/a', 'C:/a', 'a'.repeat(4097)]) {
			assert.ok(!isPackagePath(path));
		}
	});

	test('uses the same identity as installation for portable plugins', async () => {
		const { $schema } = plugin({});
		const validate = (name: string) => validateDevelopmentManifest({ $schema, name }, ['agents']);
		assert.equal((await validate('sample')).id, 'agent/sample');
		assert.equal((await validate('org.sample')).id, 'agent-dot/32c5d1746dea0e8e357908d1d1b8c09a92153bf0958a4962748b42f6394a09c1');
		for (const invalid of ['a..b', 'a--b', 'a/', '.example', 'x'.repeat(65)]) await assert.rejects(validate(invalid));
		await assert.rejects(validateDevelopmentManifest(plugin({ supported_windows: ['ide'] }), ['agents']));
	});

	test('accepts all requested windows', async () => {
		assert.deepEqual(await validateDevelopmentManifest(plugin(manifest), ['agents', 'ide']), { id: manifest.id });
		const both = { ...manifest, uiTargets: ['ide', 'agents'] };
		assert.deepEqual(await validateDevelopmentManifest(plugin(both), ['agents', 'ide']), { id: manifest.id });
		assert.equal((await validateDevelopmentManifest(plugin(both), ['ide'])).id, manifest.id);
	});

	test('rejects incompatible, unknown and repeated targets and non-local schemas', async () => {
		for (const uiTargets of [[], 'ide', ['agents'], ['ide', 'ide'], ['ide', 'other']]) {
			await assert.rejects(validateDevelopmentManifest(plugin({ ...manifest, uiTargets }), ['ide']));
		}
		await assert.rejects(validateDevelopmentManifest(plugin({ ...manifest, uiTargets: ['ide'] }), ['agents', 'ide']));
		await assert.rejects(validateDevelopmentManifest({ ...plugin(manifest), $schema: 'unknown' }, ['agents']));
		await assert.rejects(validateDevelopmentManifest(null, ['agents']));
	});
});
