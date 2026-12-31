import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2, onDidChangeLanguage, type ILocalizedString } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IDesignSystemService, type DesignSystemCatalog } from '../../canvasEditor/browser/designSystemService.js';
import { CanvasStartPicker } from '../../canvasEditor/browser/canvasStartPicker.js';
import { renderCanvasShape } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasEditorMode, CanvasTool } from '../../canvasEditor/common/canvasKinds.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { emptyCanvasResources, type CanvasLibrary, type CanvasResources } from '../../canvasEditor/common/model/canvasResources.js';
import { withDesignSystems } from '../../canvasEditor/common/model/canvasDesignTokens.js';
import { createDesignSystemFrame } from '../common/designSystemFrame.js';

export type DesignPreset = SizePreset | SystemPreset;
interface SizePreset { readonly id: string; readonly label: ILocalizedString; readonly width: number; readonly height: number; }
interface SystemPreset { readonly label: ILocalizedString; readonly frame: CanvasShape; readonly install?: CanvasLibrary; }

/** The size choice belongs to this editor. Installed systems belong to the document. */
export class DesignStartPicker extends Disposable {
	private readonly sizes: CanvasStartPicker<SizePreset>;
	private readonly systems = this._register(new MutableDisposable<CanvasStartPicker<SystemPreset>>());
	private readonly actions: HTMLElement;
	private readonly toggle: Button;
	private readonly add: Button;
	private readonly profiles?: IDesignSystemService;
	private catalog?: DesignSystemCatalog;
	private previous: CanvasResources | undefined;
	private plain = false;

	constructor(
		private readonly editor: CanvasEditorWidget,
		services: IInstantiationService,
		presets: readonly SizePreset[],
		private readonly choose: (preset: DesignPreset) => void,
	) {
		super();
		const doc = editor.domNode.ownerDocument;
		this.sizes = this._register(new CanvasStartPicker<SizePreset>(doc, localize2('sessions.design.chooseFrame', 'Choose a size for the first frame.'),
			presets.map(preset => ({ ...preset, description: `${preset.width} × ${preset.height} px` })),
			({ id, width, height }) => {
				const paper = h(doc, 'span', { className: `ash-design-frame-paper ${id}` },
					h(doc, 'span', { className: 'ash-design-frame-heading' }, localize('sessions.design.preset.heading', 'Heading')));
				paper.style.aspectRatio = `${width} / ${height}`;
				return paper;
			}, choose));
		this.sizes.element.classList.add('ash-design-start');
		this.sizes.choices.classList.add('ash-design-frame-choices');
		editor.addOverlay(this.sizes.element);
		this.actions = h(doc, 'div', { className: 'ash-design-start-actions' });
		this.toggle = this._register(new Button(this.actions, {
			...defaultButtonStyles, presentation: 'quiet', label: this.toggleLabel(),
			onClick: () => {
				this.plain = !this.plain;
				this.update();
				this.current.focus();
			},
		}));
		const importLabel = localize2('sessions.design.importSystem', 'Import design system');
		this.add = this._register(new Button(this.actions, {
			...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.add, label: importLabel.value,
			onClick: () => this.importSystem(),
		}));
		this.profiles = services.getOptional(IDesignSystemService);
		if (this.profiles) {
			const manage = localize2('sessions.design.manageSystems', 'Manage design systems');
			const settings = this._register(new Button(this.actions, {
				...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.settings, iconOnly: true,
				label: manage.value, title: manage.value, onClick: async () => { await services.get(ICommandService).executeCommand('sessions.manage.design'); },
			}));
			this._register(onDidChangeLanguage(() => { settings.label = manage.value; settings.setTitle(manage.value); }));
			this._register(this.profiles.catalog.onDidChange(() => this.update()));
			// A damaged profile catalog must not block blank frames or local snapshots.
			void this.profiles.load().catch(() => undefined);
		}
		this._register(onDidChangeLanguage(() => {
			this.toggle.label = this.toggleLabel();
			this.add.label = importLabel.value;
		}));
		this._register(editor.onDidChangeView(() => this.update()));
		this.update();
	}

	private get current() { return this.plain ? this.sizes : this.systems.value ?? this.sizes; }

	private toggleLabel(): string {
		return this.plain ? localize('sessions.design.chooseSystem', 'Design systems') : localize('sessions.design.blankFrame', 'Blank frame');
	}

	private async importSystem(): Promise<void> {
		const copy = this.editor.workingCopy;
		const isCurrent = () => !this.isDisposed && this.editor.canRun(undefined) && this.editor.domNode.isConnected;
		if (!isCurrent() || copy.isBusy || this.current.element.hidden) return;
		const before = copy.model.value.resources;
		await copy.libraries.add(isCurrent);
		if (!isCurrent() || this.current.element.hidden) return;
		if (before !== copy.model.value.resources && this.systems.value) this.current.focus();
		else this.add.focus();
	}

	private update(): void {
		const copy = this.editor.workingCopy;
		const { shapes, resources, commentPins } = copy.model.value;
		const hidden = copy.isBusy || this.editor.currentMode !== CanvasEditorMode.Design || this.editor.currentTool !== CanvasTool.Select
			|| shapes.length > 0 || !!commentPins?.length || this.editor.properties.background !== undefined;
		// Once a frame is inserted, release the previews and their layer IDs.
		// A temporary tool switch or file dialog can keep the same cards.
		const available = resources ?? emptyCanvasResources;
		const catalog = this.profiles?.catalog.get();
		if (this.previous && (shapes.length || this.previous !== available || this.catalog !== catalog)) {
			this.previous = undefined;
			this.systems.clear();
		}
		if (!hidden && !this.previous) {
			this.previous = available;
			this.catalog = catalog;
			this.plain = false;
			this.showSystems(available);
		}
		const active = this.current;
		const hideSizes = hidden || active !== this.sizes;
		if (this.sizes.element.hidden !== hideSizes) this.sizes.element.hidden = hideSizes;
		const systems = this.systems.value;
		if (systems && systems.element.hidden !== (hidden || active !== systems)) systems.element.hidden = hidden || active !== systems;
		if (hidden) return;
		this.toggle.hidden = !this.systems.value;
		if (active.choices.nextElementSibling !== this.actions) {
			active.choices.after(this.actions);
			this.toggle.label = this.toggleLabel();
		}
	}

	private showSystems(resources: CanvasResources): void {
		const cards: SystemPreset[] = [];
		const installed = new Set(resources.libraries.map(library => library.id));
		const sources = this.catalog?.systems.map(system => system.library).filter(library => !installed.has(library.id)) ?? [];
		for (const library of [...resources.libraries, ...sources]) {
			const install = installed.has(library.id) ? undefined : library;
			const frame = createDesignSystemFrame(library, install ? withDesignSystems(resources, [install]) : resources);
			if (frame) cards.push({ label: { original: library.name, value: library.name }, frame, install });
			if (cards.length === 4) break;
		}
		if (!cards.length) return;
		const picker = new CanvasStartPicker(this.editor.domNode.ownerDocument,
			localize2('sessions.design.chooseSystemHint', 'Choose a design system for the first frame.'), cards, ({ frame }) => {
				const preview = renderCanvasShape(frame);
				preview.setAttribute('preserveAspectRatio', 'xMidYMid meet');
				return preview;
			}, this.choose, localize2('sessions.design.startTitle', 'Start a design'));
		this.systems.value = picker;
		picker.element.classList.add('ash-design-start', 'ash-design-systems');
		this.editor.addOverlay(picker.element);
	}
}
