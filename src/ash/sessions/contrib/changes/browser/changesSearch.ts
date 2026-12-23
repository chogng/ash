import { addDisposableListener } from '../../../../base/browser/dom.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Range } from '../../../../editor/common/core/range.js';
import type { IDocumentDiffItem } from '../../../../editor/browser/widget/multiDiffEditor/model.js';
import { localize } from '../../../../nls.js';
import type { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import type { MultiDiffEditor } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditor.js';

interface ChangeMatch extends IQuickPickItem {
	readonly item: IDocumentDiffItem;
	readonly side: 'original' | 'modified';
	readonly range: Range;
}

export async function findChangedLines(items: readonly IDocumentDiffItem[], query: string, signal: AbortSignal): Promise<ChangeMatch[]> {
	const results: ChangeMatch[] = [];
	if (!query) return results;
	// Resolve one comparison at a time so searching does not pin the entire review.
	for (const item of items) {
		if (signal.aborted || results.length >= 200) break;
		if (item.binary || item.unavailableMessage) continue;
		using retention = item.retain?.();
		const model = await raceCancellationError(item.resolve(), signal).catch(() => undefined);
		if (!model || signal.aborted) continue;
		if (model.state.kind === 'loading') {
			using listeners = new DisposableStore();
			await new Promise<void>(resolve => {
				listeners.add(model.onDidChange(state => { if (state.kind !== 'loading') resolve(); }));
				listeners.add(addDisposableListener(signal, 'abort', () => resolve(), { once: true }));
			});
		}
		if (signal.aborted || !model.diff) continue;
		for (const side of ['modified', 'original'] as const) {
			const text = model[side];
			const ranges = model.diff.changes.flatMap(change => {
				const lines = change[side];
				const last = lines.endLineNumberExclusive - 1;
				return lines.length ? [new Range(lines.startLineNumber, 1, last, text.getLineMaxColumn(last))] : [];
			});
			if (!ranges.length) continue;
			for (const { range } of text.findMatches(query, ranges, false, false, null, false, 200 - results.length)) {
				const line = text.getLineContent(range.startLineNumber);
				const start = Math.max(0, range.startColumn - 61);
				results.push({
					item, range, side, alwaysShow: true,
					label: (side === 'modified' ? '+ ' : '− ') + line.slice(start, range.endColumn + 80).trim(),
					description: item.label + ':' + range.startLineNumber,
				});
				if (results.length >= 200) return results;
			}
		}
	}
	return results;
}

export function showChangesSearch(editor: MultiDiffEditor, quickInput: IQuickInputService, lifetime: DisposableStore): void {
	const picker = lifetime.add(quickInput.createQuickPick<ChangeMatch>());
	picker.ariaLabel = picker.placeholder = localize('sessions.changes.find', 'Find in Changes');
	picker.sortByLabel = false;
	picker.filterValue = () => '';
	let request: AbortController | undefined;
	lifetime.add(toDisposable(() => request?.abort()));
	const search = lifetime.add(new RunOnceScheduler(async () => {
		const controller = request = new AbortController();
		const matches = await findChangedLines(editor.comparisonItems, picker.value, controller.signal);
		if (controller.signal.aborted) return;
		picker.busy = false;
		picker.items = matches;
	}, 150));
	lifetime.add(picker.onDidChangeValue(value => {
		request?.abort();
		search.cancel();
		picker.items = [];
		picker.busy = !!value;
		if (value) search.schedule();
	}));
	lifetime.add(picker.onDidHide(() => lifetime.dispose()));
	lifetime.add(picker.onDidAccept(() => {
		const match = picker.selectedItems[0];
		if (!match) return;
		picker.hide();
		editor.reveal({ original: match.item.originalUri, modified: match.item.modifiedUri }, {
			range: match.range, side: match.side, highlight: true,
			onRevealed: widget => (match.side === 'original' ? widget.originalEditor : widget.modifiedEditor).focus(),
		});
	}));
	picker.show();
}
