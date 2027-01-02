import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { SelectBox, type SelectOption } from '../../../../base/browser/ui/selectbox/selectbox.js';
import type { IAction } from '../../../../base/common/actions.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { artifactExportActions, type ArtifactExportSource } from './artifactExport.js';
import './artifactExportSection.css';

interface ExportEntry {
	readonly value: string;
	readonly label: string;
	readonly action: IAction;
}

/** The editor owns the selected format. A refresh can replace the document or the available formats. */
export class ArtifactExportSection extends Disposable {
	readonly element: HTMLElement;
	private readonly select: SelectBox;
	private readonly button: Button;
	private readonly listeners = this._register(new DisposableStore());
	private entries: readonly ExportEntry[] = [];
	private selectedValue: string | undefined;
	private running = false;

	constructor(document: Document, private readonly run: (action: IAction) => Promise<unknown> = async action => action.run()) {
		super();
		const label = localize('sessions.artifacts.export', 'Export');
		const row = h(document, 'div', { className: 'ash-artifact-export-row' });
		this.select = this._register(new SelectBox(row, {
			ariaLabel: localize('sessions.design.exportFormat', 'Export format'),
			presentation: 'field',
			compactIndicator: true,
			options: [],
		}, { ...defaultSelectBoxStyles, selectBackground: undefined, selectBorder: undefined }));
		this.button = this._register(new Button(row, {
			...defaultButtonStyles, presentation: 'secondary', label,
			onClick: () => { void this.submit().catch(onUnexpectedError); },
		}));
		this.element = h(document, 'section', { className: 'ash-artifact-export', attributes: { 'aria-label': label } },
			h(document, 'h3', {}, label), row);
		this._register(this.select.onDidSelect(({ value }) => {
			this.selectedValue = value;
			this.refresh();
		}));
	}

	update(source: ArtifactExportSource): void {
		this.listeners.clear();
		const actions = artifactExportActions(source);
		this.entries = actions.map((action, index) => {
			const property = source.formats[index].property;
			if (action.onDidChange) this.listeners.add(action.onDidChange(() => this.refresh()));
			return {
				value: property?.value ?? action.id,
				label: property?.label ?? action.label,
				action,
			};
		});
		if (this.element.hidden !== (this.entries.length === 0)) this.element.hidden = this.entries.length === 0;
		this.refresh();
	}

	refresh(): void {
		const options: SelectOption[] = this.entries.map(({ value, label, action }) => ({
			value, label, disabled: !action.enabled,
		}));
		const target = this.selectedValue !== undefined && this.entries.some(entry => entry.value === this.selectedValue)
			? this.selectedValue : this.entries[0]?.value;
		this.selectedValue = target;
		if (!sameOptions(this.select.options, options) || this.select.value !== target) {
			this.select.setOptions(options, target);
		}
		const available = this.entries.some(({ action }) => action.enabled);
		const disabled = this.running || !available;
		if (this.select.enabled !== !disabled) this.select.enabled = !disabled;
		const selected = this.entries[this.select.selectedIndex];
		const enabled = !disabled && !!selected?.action.enabled;
		if (this.button.enabled !== enabled) this.button.enabled = enabled;
	}

	private async submit(): Promise<void> {
		const action = this.entries[this.select.selectedIndex]?.action;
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

function sameOptions(left: readonly SelectOption[], right: readonly SelectOption[]): boolean {
	return left.length === right.length && left.every((item, index) =>
		item.value === right[index].value && item.label === right[index].label && !!item.disabled === !!right[index].disabled);
}
