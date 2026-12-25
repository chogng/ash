import { DisposableStore } from 'vs/base/common/lifecycle.js';
import { Range } from 'vs/editor/common/core/range.js';
import { createModelServices, instantiateTextModel } from 'vs/editor/test/common/testTextModel.js';

export function transactionBaseline() {
	const store = new DisposableStore();
	const services = createModelServices(store);
	let doc, listener, latest;
	function change(result) {
		if (result?.then || !latest) throw new Error('Expected one synchronous event');
		const event = latest;
		latest = undefined;
		event.alternative = doc.getAlternativeVersionId();
		event.lines = doc.getLineCount();
		return event;
	}
	function snapshot() {
		let stream = doc.createSnapshot();
		return {
			read() {
				let text = '',
					part;
				while ((part = stream.read()) !== null) text += part;
				return text;
			},
			free() {
				stream = undefined;
			},
		};
	}
	return {
		open(text) {
			doc = instantiateTextModel(services, text, null, { detectIndentation: false });
			listener = doc.onDidChangeContent((e) => {
				if (latest) throw new Error('Multiple events');
				latest = e;
			});
		},
		apply(edits, capture = false) {
			const operations = edits.map(({ a, b, text }) => ({
				range: Range.fromPositions(doc.getPositionAt(a), doc.getPositionAt(b)),
				text,
			}));
			doc.pushEditOperations(null, operations, () => null);
			doc.pushStackElement();
			const e = change();
			if (capture) e.snapshot = snapshot();
			return e;
		},
		snapshot,
		undo: () => change(doc.undo()),
		redo: () => change(doc.redo()),
		read: () => doc.getValue(),
		close() {
			listener.dispose();
			doc.dispose();
			doc = listener = latest = undefined;
		},
		dispose() {
			store.dispose();
		},
	};
}
