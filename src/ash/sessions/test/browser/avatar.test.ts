import assert from 'node:assert/strict';
import { test } from 'mocha';
import { parseAvatar } from '../../browser/ui/avatar.js';
import { presetAt } from '../../browser/ui/avatarGallery.js';
import { avatarId, avatarPreset } from '../../browser/ui/avatarPresets.js';

test('Avatar presets cover every color exactly once per shape in both scroll directions', () => {
	const ids = new Set<string>();
	for (const style of ['ink', 'paper'] as const) {
		for (let row = -3; row < 3; row++) {
			for (let column = -12; column < 12; column++) {
				const preset = presetAt(style, column, row);
				const id = avatarId(preset);
				assert.deepEqual(avatarPreset(parseAvatar(id)), preset);
				assert.deepEqual(presetAt(style, column + 24, row), preset);
				assert.deepEqual(presetAt(style, column - 42, row + 6), preset);
				ids.add(id);
			}
		}
	}
	assert.equal(ids.size, 288);
});

test('Avatar storage accepts existing portraits, but only known style, shape and color combinations', () => {
	for (const portrait of ['🐼', 'data:image/jpeg;base64,QQ==', 'ink:stairs:periwinkle', 'paper:rain:cobalt']) {
		assert.equal(parseAvatar(portrait), portrait);
	}
	for (const portrait of ['ink:stairs:cobalt', 'paper:stairs:cobalt', 'ink:stairs:periwinkle:', 'other:stairs:mint', 'data:image/svg+xml,test', 'data:image/jpeg;base64,' + 'a'.repeat(32768)]) {
		assert.equal(parseAvatar(portrait), undefined);
	}
});
