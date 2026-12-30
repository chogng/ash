import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { ArtifactVersionHistory, type ArtifactVersion, type ArtifactVersionTarget } from './artifactVersionHistory.js';
import './media/artifactVersionDialog.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { DefaultLinesDiffComputer } from '../../../../editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost } from '../../../../workbench/browser/parts/dialogs/dialog.js';

export async function showArtifactVersions(accessor: ServicesAccessor, title: string, target: ArtifactVersionTarget, related: readonly ArtifactVersion[] = []): Promise<void> {
	const home = artifactFilesRoot(accessor.get(IUserDataProfileService).currentProfile.location);
	const history = new ArtifactVersionHistory(accessor.get(IFileService), home, target.resource);
	using dialog = new ArtifactVersionDialog(accessor.get(ILayoutService).activeContainer, title, history, target, related, accessor.get(IDialogService), accessor.get(IHostService));
	await dialog.show();
}

const origins = {
	published: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.published' }, 'Original reply'),
	related: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.related' }, 'Same title in this chat'),
	chat: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.chat' }, 'Chat edit'),
	before: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.before' }, 'Before edit'),
	manual: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.manual' }, 'Saved manually'),
	restore: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.restore' }, 'Restored'),
};

async function renderDiff(output: HTMLElement, target: ArtifactVersionTarget, before: string, after: string, signal: AbortSignal): Promise<void> {
	if (before === after) {
		output.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.same' }, 'No changes between these versions.');
		return;
	}
	const lines = target.lines ?? ((content: string) => content.split(/\r?\n/u));
	const original = lines(before);
	const modified = lines(after);
	const diff = await new DefaultLinesDiffComputer().computeDiffAsync(original, modified, {
		computeMoves: false, ignoreTrimWhitespace: false, maxComputationTimeMs: 500,
	}, signal);
	signal.throwIfAborted();
	const doc = output.ownerDocument;
	const fragment = doc.createDocumentFragment();
	let remaining = 2000;
	for (const { original: left, modified: right } of diff.changes) {
		for (const [range, values, prefix] of [[left, original, '−'], [right, modified, '+']] as const) {
			for (let number = range.startLineNumber; number < range.endLineNumberExclusive && remaining > 0; number++, remaining--) {
				const row = h(doc, 'div', { className: prefix === '+' ? 'version-added' : 'version-removed' });
				row.textContent = `${prefix} ${number}  ${values[number - 1]}`;
				fragment.append(row);
			}
		}
		if (!remaining) break;
	}
	if (!remaining || diff.hitTimeout) fragment.append(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.limited' }, 'Large comparison. Only the first changes are shown.'));
	output.replaceChildren(fragment);
	output.scrollTop = 0;
}

/** Compare two frozen inputs. Never reread the selected body between preview and confirmation. */
export class ArtifactVersionDialog extends Disposable {
	private readonly dialog: Dialog;
	private readonly timeline: HTMLElement;
	private readonly output: HTMLElement;
	private readonly status: HTMLElement;
	private readonly save: Button;
	private readonly restore: Button;
	private readonly rows = this._register(new DisposableStore());
	private current!: ReturnType<ArtifactVersionTarget['capture']>;
	private selection: { label: string; content: string; } | undefined;
	private diff: AbortController | undefined;
	private busy = false;

	constructor(container: HTMLElement, title: string, private readonly history: ArtifactVersionHistory,
		private readonly target: ArtifactVersionTarget, private readonly related: readonly ArtifactVersion[], private readonly dialogs: IDialogService, hostService?: WorkbenchDialogHost) {
		super();
		const doc = container.ownerDocument;
		this.timeline = h(doc, 'div', { className: 'version-timeline' });
		this.output = h(doc, 'div', { className: 'version-diff', attributes: { tabindex: '0', role: 'region', 'aria-label': localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.diff' }, 'Changes') } });
		this.status = h(doc, 'div', { attributes: { role: 'status' } });
		const content = h(doc, 'div', { className: 'version-content' }, this.timeline, this.output);
		const footer = h(doc, 'div', { className: 'version-actions' });
		this.save = this._register(new Button(footer, {
			...defaultButtonStyles, label: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.save' }, 'Save version'), presentation: 'secondary',
			onClick: () => void this.run(async () => {
				await this.history.checkpoint(this.current, 'manual');
				await this.refresh();
				this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.saved' }, 'Current version saved.');
			}),
		}));
		this.restore = this._register(new Button(footer, {
			...defaultButtonStyles, label: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.rollback' }, 'Restore version'), presentation: 'primary',
			onClick: () => void this.run(async () => {
				const selected = this.selection;
				if (!selected) return;
				const result = await this.dialogs.confirm({
					message: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.confirm' }, 'Restore {0}?', selected.label),
					detail: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.detail' }, 'The current content will be saved in history. Other versions will remain available.'),
					primaryButton: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.rollback' }, 'Restore version'),
				});
				if (!result.confirmed) return;
				await this.history.restore(this.current, selected.content);
				await this.refresh();
				this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.restored' }, 'Version restored.');
			}),
		}));
		this.dialog = this._register(new Dialog(container, localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.heading' }, 'Version history · {0}', title), [], createWorkbenchDialogOptions({
			layout: 'form', extraClasses: ['ash-artifact-versions'], disableDefaultAction: true,
			canClose: () => !this.busy,
			renderBody: body => body.append(content, this.status),
			renderFooter: element => element.append(footer),
		}, hostService)));
	}

	async show(): Promise<void> {
		void this.run(() => this.refresh());
		await this.dialog.show();
	}

	private async run(action: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		this.busy = this.timeline.inert = true;
		this.save.enabled = this.restore.enabled = false;
		this.status.textContent = '';
		try { await action(); }
		catch (error) { this.status.textContent = String(error); }
		finally {
			this.busy = this.timeline.inert = false;
			this.save.enabled = !!this.current;
			this.restore.enabled = !!this.selection;
		}
	}

	private async refresh(): Promise<void> {
		this.diff?.abort();
		this.selection = undefined;
		this.current = this.target.capture();
		const versions = [...await this.history.list(), ...this.related].sort((a, b) => b.time - a.time);
		const latestIsCurrent = versions.length > 1 && await this.history.matches(this.current.content, versions[0]);
		if (this.isDisposed) return;
		this.rows.clear();
		this.timeline.replaceChildren();
		if (!versions.length) {
			this.output.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.empty' }, 'Save the current content as the first version. Chat edits will also appear here.');
			return;
		}
		const doc = this.timeline.ownerDocument;
		const baseLabel = localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.base' }, 'Base');
		const targetLabel = localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.target' }, 'Compare');
		const header = h(doc, 'div', { className: 'version-row version-header' });
		for (const label of [localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.time' }, 'Timeline'), baseLabel, targetLabel]) {
			const span = doc.createElement('span');
			span.textContent = label;
			header.append(span);
		}
		this.timeline.append(header);
		const labels = [localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.current' }, 'Current content'), ...versions.map((entry, index) =>
			localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.entry' }, '{0} · {1} · {2}', versions.length - index, origins[entry.origin], new Date(entry.time).toLocaleString()))];
		const read = (index: number) => index === 0 ? this.current.content : versions[index - 1].read();
		let base = 0;
		let target = latestIsCurrent ? 2 : 1;
		const compare = async () => {
			this.diff?.abort();
			const { signal } = this.diff = new AbortController();
			this.selection = undefined;
			this.restore.enabled = false;
			this.output.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.loading' }, 'Comparing…');
			try {
				const [before, after] = await Promise.all([read(base), read(target)]);
				signal.throwIfAborted();
				await renderDiff(this.output, this.target, before, after, signal);
				signal.throwIfAborted();
				if (after !== this.current.content && target !== base) {
					this.selection = { label: labels[target], content: after };
					this.restore.enabled = !this.busy;
				}
			} catch (error) {
				if (!signal.aborted) this.output.textContent = String(error);
			}
		};
		for (const [index, label] of labels.entries()) {
			const row = h(doc, 'div', { className: 'version-row' });
			const text = doc.createElement('span');
			text.textContent = label;
			row.append(text);
			for (const name of ['base', 'target']) {
				const radio = doc.createElement('input');
				radio.type = 'radio';
				radio.name = 'artifact-version-' + name;
				radio.checked = index === (name === 'base' ? base : target);
				radio.setAttribute('aria-label', (name === 'base' ? baseLabel : targetLabel) + ' ' + label);
				this.rows.add(addDisposableListener(radio, 'change', () => {
					if (name === 'base') base = index;
					else target = index;
					void compare();
				}));
				row.append(radio);
			}
			this.timeline.append(row);
		}
		void compare();
	}

	override dispose(): void {
		this.diff?.abort();
		super.dispose();
	}
}
