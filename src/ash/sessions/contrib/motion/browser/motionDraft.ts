import { loadCanvasRuntime } from '../../canvas/common/engine/canvasRuntime.js';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { readArtifactSessionBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { discardUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import type { ArtifactStarterDraft } from '../../artifact/browser/artifactSessionEntry.js';
import { openCanvasDraft } from '../../canvasEditor/browser/canvasEditorCommands.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/workingCopy/canvasWorkingCopy.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/workingCopy/canvasWorkingCopyService.js';
import { MotionTimeline } from '../common/motion.js';
import { createMotionTemplate, type MotionBrief } from '../common/motionTemplates.js';
import { MotionStarter } from './motionStarter.js';
import { sceneLength } from './motionStrip.js';

const drafts = new WeakSet<CanvasWorkingCopy>();
export function hasMotionDraft(copy: CanvasWorkingCopy): boolean { return drafts.has(copy); }

/** A gallery draft and its player share one unsaved canvas. No document is stored until the first edit. */
export class MotionDraft extends Disposable {
	readonly element: HTMLElement;
	private readonly starter: MotionStarter;
	private readonly card: HTMLElement;
	private readonly title: HTMLElement;
	private readonly detail: HTMLElement;
	private preview?: CanvasWorkingCopy;
	private sound?: MotionBrief['sound'];
	private readonly changes = this._register(new DisposableStore());
	private readonly editors: IEditorService;
	private readonly copies: ICanvasWorkingCopyService;
	private documentId?: string;
	private restoring?: Promise<void>;

	constructor(owner: Document, private readonly services: IInstantiationService, private readonly prompt: (next: string, choices: readonly string[]) => void, private readonly draft?: ArtifactStarterDraft) {
		super();
		this.starter = this._register(new MotionStarter(owner, services, { prompt, create: brief => void this.applyTemplate(brief).catch(onUnexpectedError) }));
		const icon = h(owner, 'span', { className: 'ash-motion-draft-icon ash-artifact-type', attributes: { 'data-artifact-kind': 'motion', 'aria-hidden': 'true' } });
		appendIcon(Lxicon.motionLarge, icon);
		this.title = h(owner, 'strong');
		this.detail = h(owner, 'span');
		this.card = h(owner, 'div', { className: 'ash-motion-draft-card' }, icon, h(owner, 'div', {}, this.title, this.detail));
		this.card.hidden = true;
		this._register(new Button(this.card, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small',
			label: localize('sessions.motion.openFilm', 'Open'),
			onClick: () => void this.openPreview().then(() => {
				if (!this.isDisposed && this.previewVisible) this.editors.focusActiveEditor();
			}).catch(onUnexpectedError),
		}));
		this.element = h(owner, 'div', { className: 'ash-motion-draft' }, this.starter.element, this.card);
		this._register(toDisposable(() => this.element.remove()));
		this.editors = services.invokeFunction(accessor => accessor.get(IEditorService));
		this.copies = services.invokeFunction(accessor => accessor.get(ICanvasWorkingCopyService));
		this._register(this.editors.onDidVisibleEditorsChange(() => this.refresh()));
		this._register(toDisposable(() => {
			if (this.preview) {
				drafts.delete(this.preview);
				void this.releaseEmptyPreview(this.preview).catch(onUnexpectedError);
			}
		}));
		if (draft?.documentId) {
			this.documentId = draft.documentId;
			this.starter.element.hidden = true;
			this.restoring = this.restore(this.documentId).finally(() => {
				this.restoring = undefined;
				if (!this.isDisposed) this.refresh();
			});
			void this.restoring.catch(onUnexpectedError);
		}
	}

	get ready(): Promise<void> | undefined { return this.restoring; }

	private async restore(id: string): Promise<void> {
		using pending = new DisposableStore();
		const reference = pending.add(await this.copies.acquire(id));
		if (!reference || this.isDisposed) return;
		const copy = reference.object;
		if (copy.isDisposed || copy.artifactKind !== 'motion') return;
		const bindings = this.services.invokeFunction(accessor => readArtifactSessionBindings(accessor.get(IStorageService)));
		if (bindings.some(binding => extUri.isEqual(binding.resource, copy.resource))) return;
		this.attach(copy);
		pending.delete(reference);
		this.changes.add(reference);
	}

	private attach(copy: CanvasWorkingCopy | undefined): void {
		this.changes.clear();
		if (this.preview) drafts.delete(this.preview);
		this.preview = copy;
		this.sound = undefined;
		if (copy) {
			drafts.add(copy);
			this.changes.add(Event.any(copy.onDidChangeContent, copy.onDidChangeLabel)(() => this.refresh()));
			this.changes.add(autorun(reader => {
				if (!this.copies.artifacts.read(reader).has(copy.model.value.documentId)) this.attach(undefined);
			}));
		}
		this.refresh();
	}

	private get previewVisible(): boolean {
		const copy = this.preview;
		return !!copy && !copy.isDisposed && this.editors.visibleEditors.some(input => extUri.isEqual(input.resource, copy.resource));
	}

	get resource() {
		return this.preview && !this.preview.isDisposed && this.preview.model.value.shapes.length ? this.preview.resource : undefined;
	}

	get instruction(): string {
		if (!this.resource || !this.preview) return this.starter.instruction;
		const film = new MotionTimeline(this.preview.model.value.shapes);
		const sound = this.sound ? ` Sound preference: ${this.sound}.` : '';
		return `Edit the existing Motion film (${film.shots.length} scenes, ${film.duration / 1000} seconds, ${film.width} by ${film.height}). Keep its timing and artwork unless the request changes them.${sound}`;
	}

	private refresh(): void {
		if (this.restoring) return;
		const copy = this.preview;
		const id = this.resource && copy?.model.value.documentId;
		if (id !== this.documentId) {
			this.documentId = id;
			this.draft?.rememberDocument(id);
		}
		this.starter.element.hidden = !!this.resource;
		this.card.hidden = !this.resource;
		if (this.card.hidden || !copy) return;
		const film = new MotionTimeline(copy.model.value.shapes);
		this.title.textContent = copy.name;
		this.detail.textContent = localize('sessions.motion.filmSummary', '{0} scenes · {1} · {2}', film.shots.length, sceneLength(film.duration), film.shots[0]?.frame.scene.ratio ?? `${film.width} × ${film.height}`);
	}

	async openPreview(): Promise<void> {
		if (this.restoring) await this.restoring;
		if (!this.isDisposed) await loadCanvasRuntime();
		if (this.isDisposed || this.previewVisible) return;
		if (!this.preview || this.preview.isDisposed) {
			this.attach(this.copies.createArtifactDocument('motion', []));
		}
		const copy = this.preview!;
		await this.services.invokeFunction(openCanvasDraft, copy);
		if (this.isDisposed) await this.releaseEmptyPreview(copy);
		else this.refresh();
	}

	private async applyTemplate(brief: MotionBrief): Promise<void> {
		await this.openPreview();
		const copy = this.preview;
		if (!copy || !this.previewVisible || this.isDisposed || copy.isBusy || copy.model.value.shapes.length) return;
		this.sound = brief.sound;
		copy.model.applyEdit(createMotionTemplate(brief));
		this.prompt('', [brief.template.prompt]);
		this.editors.focusActiveEditor();
	}

	private async releaseEmptyPreview(copy: CanvasWorkingCopy): Promise<void> {
		if (copy.isDisposed || copy.isDirty || copy.isBusy || copy.savedRevision || copy.model.value.shapes.length) return;
		const { editors, storage } = this.services.invokeFunction(accessor => ({
			editors: accessor.get(IEditorPart), storage: accessor.get(IStorageService),
		}));
		for (const group of editors.groups) {
			for (const { editor: input } of [...group.editors]) {
				if (extUri.isEqual(input.resource, copy.resource) && !await group.closeEditor(input)) return;
			}
		}
		discardUntitledArtifact(storage, copy.resource);
	}
}
