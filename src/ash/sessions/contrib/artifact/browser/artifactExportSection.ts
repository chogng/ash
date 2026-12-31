import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { IAction } from '../../../../base/common/actions.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { artifactExportActions, type ArtifactExportSource } from './artifactExport.js';
import './artifactExportSection.css';

/** The editor owns the selected format. A refresh can replace the document or the available formats. */
export class ArtifactExportSection extends Disposable {
	readonly element: HTMLElement;
	private readonly select: HTMLSelectElement;
	private readonly button: Button;
	private readonly listeners = this._register(new DisposableStore());
	private actions: readonly IAction[] = [];
	private running = false;

	constructor(document: Document, private readonly run: (action: IAction) => Promise<unknown> = async action => action.run()) {
		super();
		const label = localize('sessions.artifacts.export', 'Export');
		this.select = h(document, 'select', { attributes: { 'aria-label': localize('sessions.design.exportFormat', 'Export format') } });
		const row = h(document, 'div', { className: 'ash-artifact-export-row' }, this.select);
		this.button = this._register(new Button(row, {
			...defaultButtonStyles, presentation: 'secondary', label,
			onClick: () => { void this.submit().catch(onUnexpectedError); },
		}));
		this.element = h(document, 'section', { className: 'ash-artifact-export', attributes: { 'aria-label': label } },
			h(document, 'h3', {}, label), row);
		this._register(addDisposableListener(this.select, 'change', () => this.refresh()));
	}

	update(source: ArtifactExportSource): void {
		const previous = this.select.value;
		this.listeners.clear();
		this.actions = artifactExportActions(source);
		for (const [index, action] of this.actions.entries()) {
			const property = source.formats[index].property;
			const value = property?.value ?? action.id;
			const label = property?.label ?? action.label;
			const option = this.select.options[index];
			if (!option || option.value !== value || option.text !== label) {
				this.select.options[index] = h(this.element.ownerDocument, 'option', { properties: { value } }, label);
			}
			if (action.onDidChange) this.listeners.add(action.onDidChange(() => this.refresh()));
		}
		if (this.select.length !== this.actions.length) this.select.length = this.actions.length;
		if (this.element.hidden !== (this.actions.length === 0)) this.element.hidden = this.actions.length === 0;
		if (this.select.value !== previous) this.select.value = previous;
		if (this.select.selectedIndex < 0) this.select.selectedIndex = 0;
		this.refresh();
	}

	refresh(): void {
		let available = false;
		for (const [index, action] of this.actions.entries()) {
			const option = this.select.options[index];
			const disabled = !action.enabled;
			if (option.disabled !== disabled) option.disabled = disabled;
			if (!disabled) available = true;
		}
		const disabled = this.running || !available;
		if (this.select.disabled !== disabled) this.select.disabled = disabled;
		const selected = this.select.selectedOptions[0];
		const enabled = !disabled && !!selected && !selected.disabled;
		if (this.button.enabled !== enabled) this.button.enabled = enabled;
	}

	private async submit(): Promise<void> {
		const action = this.actions[this.select.selectedIndex];
		if (this.running || !action?.enabled) return;
		this.running = true;
		this.refresh();
		try {
			await this.run(action);
		} finally {
			this.running = false;
			if (!this.isDisposed) this.refresh();
		}
	}
}
