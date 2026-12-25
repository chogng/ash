const { transactionBaseline } = await import(process.env.VS_BUNDLE);
const { TextModel: Original } = await import(process.env.POC + '/ash.cjs');
export function model(mode, builds) {
	if (mode === 'vs') return transactionBaseline();
	let doc, listener, latest;
	function snapshot() {
		let snap = doc.createSnapshot();
		return {
			read() {
				let s = '',
					x;
				while ((x = snap.read()) !== null) s += x;
				return s;
			},
			free() {
				snap.release?.();
				snap = null;
			},
		};
	}
	function event(result, capture) {
		if (!latest || result !== latest) throw Error('Missing event');
		latest = undefined;
		return {
			versionId: result.version,
			alternative: doc.getAlternativeVersionId(),
			lines: doc.getLineCount(),
			changes: result.changes,
			tx: result.transactionId,
			snapshot: capture ? snapshot() : undefined,
		};
	}
	return {
		open(s) {
			doc = new (builds[mode] ?? Original)(s);
			listener = doc.onDidChangeContent((e) => {
				if (latest) throw Error('Multiple events');
				latest = e;
			});
		},
		apply(edits, capture = false) {
			const ops = edits.map(({ a, b, text }) => {
				const p = doc.getPositionAt(a),
					q = doc.getPositionAt(b);
				return {
					range: {
						startLineNumber: p.lineNumber,
						startColumn: p.column,
						endLineNumber: q.lineNumber,
						endColumn: q.column,
					},
					text,
				};
			});
			const result = doc.applyOperations(ops);
			return result ? event(result, capture) : undefined;
		},
		undo: () => event(doc.undo()),
		redo: () => event(doc.redo()),
		read: () => doc.getText(),
		snapshot,
		close() {
			listener.dispose();
			doc.dispose();
			doc = listener = undefined;
		},
		dispose() {},
	};
}
