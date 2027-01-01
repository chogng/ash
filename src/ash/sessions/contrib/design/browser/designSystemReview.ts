import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { artifactNameMaxLength, isArtifactName } from '../../artifact/common/artifactWorkspace.js';
import { compileDesignSystem, designSystemManifest } from '../../designSystem/browser/designSystemService.js';
import { IDesignSystemService, type DesignSystem, type DesignSystemSource } from '../../designSystem/common/designSystem.js';
import { CanvasStillView } from '../../canvas/browser/rendering/still/canvasStillView.js';
import { maxDesignGuidanceLength, type CanvasLibrary } from '../../canvas/common/model/canvasResources.js';
import { designShadowValues, designVariableReader } from '../../designSystem/common/designTokens.js';
import { createDesignSystemFrame } from '../common/designSystemFrame.js';
import './designSystemReview.css';

export function systemDescription(library: CanvasLibrary): string {
	const resources = library.document.resources!;
	const variables = resources.variables.length;
	const text = resources.styles.filter(item => item.kind === 'text').length;
	const effects = resources.styles.filter(item => item.kind === 'effect').length;
	return [
		resources.collections[0]?.modes.map(mode => mode.name).join(' / '),
		variables === 1 ? localize('sessions.design.singleVariable', '1 variable') : variables && localize('sessions.design.variableCount', '{0} variables', variables),
		text === 1 ? localize('sessions.design.singleTextStyle', '1 text style') : text && localize('sessions.design.textStyleCount', '{0} text styles', text),
		effects === 1 ? localize('sessions.design.singleEffect', '1 effect style') : effects && localize('sessions.design.effectCount', '{0} effect styles', effects),
	].filter(Boolean).join(' · ');
}

function systemPreview(doc: Document, store: DisposableStore, { library, source }: DesignSystem, notes?: HTMLElement): HTMLElement {
	const resources = library.document.resources!;
	const collection = resources.collections[0];
	const previews = h(doc, 'div', { className: 'ash-design-system-samples' });
	for (const mode of collection?.modes ?? [undefined]) {
		const scoped = mode ? { ...resources, modes: { [collection.id]: mode.id } } : resources;
		const frame = createDesignSystemFrame(library, scoped);
		if (frame) {
			const viewport = svg(doc, 'svg', { attributes: { 'aria-hidden': 'true' } });
			store.add(new CanvasStillView(viewport)).showFrame(frame, new Map(), 640);
			const sample = h(doc, 'figure', {}, viewport);
			if (mode) sample.append(h(doc, 'figcaption', {}, mode.name));
			previews.append(sample);
		}
	}
	const summary = h(doc, 'div', { className: 'ash-design-system-summary' }, systemDescription(library));
	const result = h(doc, 'div', { className: 'ash-design-system-review' }, previews, summary);
	if (notes) result.append(notes);
	else if (library.guidance) result.append(h(doc, 'div', { className: 'ash-design-system-notes' }, library.guidance));
	const details = h(doc, 'details', {}, h(doc, 'summary', {}, localize('sessions.design.inspectTokens', 'Inspect tokens')));
	// Leave the full list out of the modal's initial focus and layout work.
	details.ontoggle = () => {
		if (!details.open || details.childElementCount > 1) return;
		const values = h(doc, 'dl');
		const add = (name: string, description: string, usage?: string) => {
			const detail = h(doc, 'dd', {}, description);
			if (usage) detail.append(h(doc, 'div', {}, usage));
			values.append(h(doc, 'dt', {}, name), detail);
		};
		const read = designVariableReader(resources);
		for (const variable of resources.variables) {
			const modes = Object.values(read(variable));
			add(variable.name, modes.map(value => typeof value === 'number' ? value + ' px' : value).join(' / '), variable.usage);
		}
		for (const style of resources.styles) {
			if (style.kind === 'effect') {
				add(style.name, Object.values(designShadowValues(resources, style)).join(' / '), style.usage);
				continue;
			}
			const { fontFamily, fontSize, fontWeight, lineHeight } = style.values;
			add(style.name, [fontFamily, fontSize + ' px', fontWeight, lineHeight && lineHeight + ' px'].filter(Boolean).join(' · '), style.usage);
		}
		details.append(values);
	};
	const manifest = h(doc, 'details', {}, h(doc, 'summary', {}, localize('sessions.design.inspectManifest', 'View tokens.json')));
	manifest.ontoggle = () => {
		if (manifest.open && manifest.childElementCount === 1) manifest.append(h(doc, 'pre', {}, designSystemManifest(source.tokens)));
	};
	result.append(details, manifest);
	return result;
}

interface DesignSystemReview {
	readonly source: DesignSystemSource;
	readonly replacing?: CanvasLibrary;
	readonly mode?: 'inspect' | 'edit';
	readonly provenance?: string;
	readonly isCurrent?: () => boolean;
	readonly signal: AbortSignal;
}

/** Manual imports and Agent proposals use the same explicit, cancellable profile write. */
export async function reviewDesignSystem(services: IInstantiationService, request: DesignSystemReview): Promise<DesignSystem | undefined> {
	const { source, replacing, mode, signal } = request;
	const systems = services.get(IDesignSystemService);
	const preview = await compileDesignSystem(source, replacing?.id);
	if (signal.aborted) return;
	const container = services.get(ILayoutService).activeContainer;
	const doc = container.ownerDocument;
	using store = new DisposableStore();
	if (mode === 'inspect') {
		const body = systemPreview(doc, store, preview);
		const dialog = store.add(new Dialog(container, source.name, [], createWorkbenchDialogOptions({
			layout: 'form', closeOnBackdropClick: true, disableDefaultAction: true, renderBody: node => node.append(body),
		}, services.getOptional(IHostService))));
		store.add(addDisposableListener(signal, 'abort', () => dialog.dispose()));
		await dialog.show();
		return;
	}
	const label = h(doc, 'label', {}, localize('sessions.design.systemName', 'Design system name'));
	const name = store.add(new InputBox(label, { presentation: 'form' }));
	name.inputElement.maxLength = artifactNameMaxLength;
	name.inputElement.required = true;
	name.value = replacing?.name ?? source.name;
	const notesTitle = localize('sessions.design.usageNotes', 'Usage notes');
	const notes = h(doc, 'details', { properties: { open: !!source.guidance || mode === 'edit' } }, h(doc, 'summary', {}, notesTitle));
	const guidance = store.add(new InputBox<true>(notes, {
		presentation: 'form', flexibleHeight: true, multiline: { sizing: 'fixed' }, ariaLabel: notesTitle,
	}));
	guidance.inputElement.maxLength = maxDesignGuidanceLength;
	guidance.value = source.guidance ?? '';
	const body = systemPreview(doc, store, preview, notes);
	const error = h(doc, 'div', { className: 'ash-design-system-error', attributes: { role: 'alert' } });
	const form = h(doc, 'form', { className: 'ash-design-system-form' }, label, body, error);
	if (request.provenance) form.prepend(h(doc, 'div', { className: 'ash-design-system-notes' }, request.provenance));
	if (replacing) form.append(h(doc, 'div', {}, localize('sessions.design.replaceHint', 'Existing documents keep their saved version until an update is accepted.')));
	const title = mode === 'edit' ? localize('sessions.design.editTitle', 'Edit design system')
		: replacing ? localize('sessions.design.replaceTitle', 'Replace {0}', replacing.name) : localize('sessions.design.reviewSystem', 'Review design system');
	const save = mode === 'edit' ? localize('sessions.design.saveChanges', 'Save changes')
		: replacing ? localize('sessions.design.replaceSystem', 'Replace') : localize('sessions.design.saveSystem', 'Save design system');
	const dialog = store.add(new Dialog(container, title, [save, localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({ form, cancelId: 1, closeOnBackdropClick: true }, services.getOptional(IHostService))));
	store.add(addDisposableListener(signal, 'abort', () => dialog.dispose()));
	const submit = dialog.getButton(0);
	const update = () => { submit.enabled = !dialog.formBusy && isArtifactName(name.value.trim()); };
	store.add(name.onDidChange(update));
	update();
	let saved: DesignSystem | undefined;
	store.add(addDisposableListener(form, 'submit', async event => {
		event.preventDefault();
		if (signal.aborted || dialog.formBusy || !submit.enabled) return;
		dialog.formBusy = true;
		name.readOnly = true;
		guidance.readOnly = true;
		error.textContent = '';
		update();
		try {
			if (request.isCurrent && !request.isCurrent()) throw new Error(localize('sessions.design.proposalExpired', 'The design request changed. Cancel this review and try again.'));
			saved = await systems.save({ ...preview.source, name: name.value.trim(), guidance: guidance.value.trim() }, replacing, signal);
			dialog.dispose();
		} catch (cause) {
			if (signal.aborted || dialog.isDisposed) return;
			dialog.formBusy = false;
			name.readOnly = false;
			guidance.readOnly = false;
			error.textContent = toErrorMessage(cause);
			update();
			submit.focus();
		}
	}));
	const closed = dialog.show();
	name.focus();
	await closed;
	return saved;
}
