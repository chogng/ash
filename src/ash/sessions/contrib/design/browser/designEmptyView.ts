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
import { renderCanvasShape } from '../../canvas/browser/rendering/canvasSvgRenderer.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { emptyCanvasResources, type CanvasLibrary, type CanvasResources } from '../../canvas/common/model/canvasResources.js';
import { withDesignSystems } from '../../canvas/common/model/canvasDesignTokens.js';
import { createDesignSystemFrame } from '../common/designSystemFrame.js';
import './media/designEmptyView.css';

export type DesignPreset = SizePreset | SystemPreset;
interface SizePreset { readonly id: string; readonly label: ILocalizedString; readonly width: number; readonly height: number; }
interface SystemPreset { readonly label: ILocalizedString; readonly frame: CanvasShape; readonly install?: CanvasLibrary; }

function systemPresets(resources: CanvasResources, catalog: DesignSystemCatalog | undefined): SystemPreset[] {
	const cards: SystemPreset[] = [];
	const installed = new Set(resources.libraries.map(library => library.id));
	const sources = catalog?.systems.map(system => system.library).filter(library => !installed.has(library.id)) ?? [];
	for (const library of [...resources.libraries, ...sources]) {
		const install = installed.has(library.id) ? undefined : library;
		const frame = createDesignSystemFrame(library, install ? withDesignSystems(resources, [install]) : resources);
		if (frame) cards.push({ label: { original: library.name, value: library.name }, frame, install });
		if (cards.length === 4) break;
	}
	return cards;
}

/** Offers the first frame while the Design workspace is empty. */
export class DesignEmptyView extends Disposable {
	private readonly sizes: CanvasStartPicker<SizePreset>;
	private readonly systems = this._register(new MutableDisposable<CanvasStartPicker<SystemPreset>>());
	private readonly actions: HTMLElement;
	private readonly toggle: Button;
	private readonly add: Button;
	private current: CanvasStartPicker<DesignPreset>;

	constructor(
		private readonly editor: CanvasEditorWidget,
		services: IInstantiationService,
		presets: readonly SizePreset[],
		choose: (preset: DesignPreset) => void,
	) {
		super();
		const doc = editor.ownerDocument;
		this.sizes = this._register(new CanvasStartPicker<SizePreset>(doc, localize2('sessions.design.chooseFrame', 'Choose a size for the first frame.'),
			presets.map(preset => ({ ...preset, description: `${preset.width} × ${preset.height} px` })),
			({ id, width, height }) => {
				const paper = h(doc, 'span', { className: `ash-design-frame-paper ${id}` },
					h(doc, 'span', { className: 'ash-design-frame-heading' }, localize('sessions.design.preset.heading', 'Heading')));
				paper.style.aspectRatio = `${width} / ${height}`;
				return paper;
			}, choose));
		this.sizes.choices.classList.add('ash-design-frame-choices');
		this.current = this.sizes;
		this.actions = h(doc, 'div', { className: 'ash-design-start-actions' });
		this.toggle = this._register(new Button(this.actions, {
			...defaultButtonStyles, presentation: 'quiet', label: this.toggleLabel(),
			onClick: () => {
				if (!this.systems.value) return;
				this.show(this.current === this.sizes ? this.systems.value : this.sizes);
				this.current.focus();
			},
		}));
		const importLabel = localize2('sessions.design.importSystem', 'Import design system');
		this.add = this._register(new Button(this.actions, {
			...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.add, label: importLabel.value,
			onClick: () => this.importSystem(),
		}));
		const profiles = services.getOptional(IDesignSystemService);
		const { model } = editor.workingCopy;
		let resources = model.value.resources;
		const updateSystems = () => {
			const cards = systemPresets(resources ?? emptyCanvasResources, profiles?.catalog.get());
			this.systems.value = cards.length ? new CanvasStartPicker<SystemPreset>(doc,
				localize2('sessions.design.chooseSystemHint', 'Choose a design system for the first frame.'), cards, ({ frame }) => {
					const preview = renderCanvasShape(frame);
					preview.setAttribute('preserveAspectRatio', 'xMidYMid meet');
					return preview;
				}, choose, localize2('sessions.design.startTitle', 'Start a design')) : undefined;
			this.systems.value?.element.classList.add('ash-design-systems');
			this.toggle.hidden = !this.systems.value;
			this.show(this.systems.value ?? this.sizes);
		};
		this._register(model.onDidChange(() => {
			if (resources === model.value.resources) return;
			resources = model.value.resources;
			updateSystems();
		}));
		if (profiles) {
			const manage = localize2('sessions.design.manageSystems', 'Manage design systems');
			const settings = this._register(new Button(this.actions, {
				...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.settings, iconOnly: true,
				label: manage.value, title: manage.value, onClick: async () => { await services.get(ICommandService).executeCommand('sessions.manage.design'); },
			}));
			this._register(onDidChangeLanguage(() => { settings.label = manage.value; settings.setTitle(manage.value); }));
			this._register(profiles.catalog.onDidChange(updateSystems));
			// A damaged profile catalog must not block sizes or local snapshots.
			void profiles.load().catch(() => undefined);
		}
		this._register(onDidChangeLanguage(() => {
			this.toggle.label = this.toggleLabel();
			this.add.label = importLabel.value;
		}));
		updateSystems();
	}

	setVisible(visible: boolean): void {
		const { element } = this.current;
		const hidden = !visible;
		if (element.hidden !== hidden) element.hidden = hidden;
	}

	private show(picker: CanvasStartPicker<DesignPreset>): void {
		const previous = this.current.element;
		if (picker === this.current && previous.parentNode) return;
		const hidden = previous.hidden;
		previous.hidden = true;
		previous.remove();
		this.current = picker;
		picker.element.hidden = hidden;
		picker.element.classList.add('ash-design-start');
		picker.choices.after(this.actions);
		this.toggle.label = this.toggleLabel();
		this.editor.addOverlay(picker.element);
	}

	private toggleLabel(): string {
		return this.current === this.sizes ? localize('sessions.design.chooseSystem', 'Design systems') : localize('sessions.design.blankFrame', 'Blank frame');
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
}
