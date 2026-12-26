import assert from 'node:assert/strict';
import { test } from 'mocha';
import { ViewDecorationsChangedEvent, ViewFlushedEvent, ViewTokensChangedEvent } from '../../common/viewEvents.js';
import { ViewModelEventDispatcher } from '../../common/viewModelEventDispatcher.js';

test('collected decoration invalidations share flags within a projection and stop at a flush', () => {
	using dispatcher = new ViewModelEventDispatcher();
	const batch = dispatcher.beginEmitViewEvents();
	const first = new ViewDecorationsChangedEvent({ affectsMinimap: true, affectsLineNumber: false, affectsGlyphMargin: false, affectsOverviewRuler: false });
	const second = new ViewDecorationsChangedEvent({ affectsMinimap: false, affectsLineNumber: true, affectsGlyphMargin: true, affectsOverviewRuler: false });
	const tokens = new ViewTokensChangedEvent([{ fromLineNumber: 2, toLineNumber: 2 }]);
	const flush = new ViewFlushedEvent();
	dispatcher.emitSingleViewEvent(first);
	dispatcher.emitSingleViewEvent(tokens);
	dispatcher.emitSingleViewEvent(second);
	dispatcher.emitSingleViewEvent(flush);
	dispatcher.emitSingleViewEvent(first);
	dispatcher.endEmitViewEvents();
	assert.deepEqual(batch.viewEvents, [
		new ViewDecorationsChangedEvent({ affectsMinimap: true, affectsLineNumber: true, affectsGlyphMargin: true, affectsOverviewRuler: false }),
		tokens, flush, first,
	]);
});
