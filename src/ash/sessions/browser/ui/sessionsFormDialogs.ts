import { addDisposableListener, h } from '../../../base/browser/dom.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../base/common/lifecycle.js';
import { IHostService } from '../../../workbench/services/host/browser/host.js';
import { createWorkbenchFormDialog, FormDialogButton } from '../../../workbench/browser/parts/dialogs/dialog.js';

import './sessionsFormDialogs.css';

export interface FormEffects {
	browse(action: () => Promise<void>): Promise<void>;
	changed(): void;
}

export class SessionsFormDialogs extends Disposable {
	private readonly active = this._register(new MutableDisposable<DisposableStore>());

	constructor(private readonly hostService: IHostService, private readonly state?: () => { loading: boolean; error?: string; }) { super(); }

	protected field(container: HTMLElement, title: string): HTMLLabelElement {
		const document = container.ownerDocument;
		const label = h(document, 'label', { className: 'ash-sessions-form-field' }, h(document, 'span', {}, title));
		container.append(label);
		return label;
	}

	protected async show(host: HTMLElement, title: string, render: (form: HTMLFormElement, resources: DisposableStore, effects: FormEffects) => {
		valid(): boolean;
		dirty(): boolean;
		primary: { label: string; run(): Promise<boolean>; };
		secondary?: { label: string; run(): Promise<boolean>; };
		onBusyChange?(busy: boolean, browsing: boolean): void;
	}, createDialog = createWorkbenchFormDialog): Promise<boolean> {
		if (this.isDisposed || this.active.value || this.state?.().loading) return false;
		const resources = new DisposableStore();
		this.active.value = resources;
		const document = host.ownerDocument;
		const state = this.state;
		const form = h(document, 'form', { className: 'ash-sessions-form' });
		const error = h(document, 'p', { className: 'ash-sessions-form-error', attributes: { role: 'status' } });
		let busy: 'browse' | 'submit' | undefined;
		let saved = false;
		const content = render(form, resources, {
			browse: action => perform(async () => { await action(); return false; }, false),
			changed: () => update(),
		});
		form.append(error);
		const secondary = content.secondary;
		const dialog = resources.add(createDialog(host, title, form, {
			primaryButton: content.primary.label,
			secondaryButton: secondary && { label: secondary.label, run: () => void perform(secondary.run) },
			shouldConfirmDiscard: () => !saved && content.dirty(),
		}, this.hostService));
		const primary = dialog.getButton(FormDialogButton.Submit);
		const dispatch = secondary && dialog.getButton(FormDialogButton.Secondary);
		const update = () => {
			dialog.formBusy = !!busy;
			primary.enabled = content.valid();
			if (primary.label !== content.primary.label) primary.label = content.primary.label;
			if (dispatch && secondary) {
				dispatch.enabled = primary.enabled;
				if (dispatch.label !== secondary.label) dispatch.label = secondary.label;
			}
			content.onBusyChange?.(!!busy, busy === 'browse');
		};
		async function perform(action: () => Promise<boolean>, submit = true): Promise<void> {
			if (busy || (submit && !content.valid())) return;
			busy = submit ? 'submit' : 'browse';
			error.textContent = '';
			update();
			try {
				saved = await action();
				if (submit && !saved) error.textContent = state?.().error ?? '';
			}
			catch (cause) { error.textContent = String(cause); }
			finally { busy = undefined; }
			if (!form.isConnected) return;
			update();
			if (saved) await dialog.requestClose();
		}
		resources.add(addDisposableListener(form, 'input', update));
		resources.add(addDisposableListener(form, 'submit', event => { event.preventDefault(); void perform(content.primary.run); }));
		update();
		try { await dialog.show(); return saved; }
		finally { this.active.clear(); }
	}
}
