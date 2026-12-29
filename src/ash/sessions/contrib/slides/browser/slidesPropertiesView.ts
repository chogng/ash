import './media/slidesPropertiesView.css';
import { h } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Orientation, Sash, SashState } from '../../../../base/browser/ui/sash/sash.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { type DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { clamp } from '../../../../base/common/numbers.js';
import { constObservable } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { toggleArtifactDetails } from '../../artifact/browser/artifactProperties.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import { CanvasLayersWidget } from '../../canvasEditor/browser/canvasLayersView.js';
import { CanvasPropertiesViewPane } from '../../canvasEditor/browser/canvasPropertiesView.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { SlideAnimationInspector } from './slideAnimationInspector.js';

type Tab = 'properties' | 'animate';
const defaultLayerHeight = 180;
const minLayerHeight = 72;
const maxLayerHeight = 480;

export class SlidesPropertiesViewPane extends CanvasPropertiesViewPane {
	static readonly properties = {
		kind: ArtifactWorkspaceId.Slides,
		title: 'Slide properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.slides.properties' },
	} as const;

	private declare tabs?: TabList<Tab>;

	protected override renderProperties(editor: CanvasEditorWidget, store: DisposableStore): void {
		const { properties } = editor;
		const { domNode } = properties;
		const doc = domNode.ownerDocument;
		const header = h(doc, 'div', { className: 'ash-slide-properties-header' });
		const layers = h(doc, 'details', { className: 'ash-slide-layers', properties: { open: true } });
		const animation = h(doc, 'div', { className: 'ash-slide-animation' });
		this.contentElement.prepend(header, layers);
		this.contentElement.append(animation);
		store.add(toDisposable(() => {
			this.tabs = undefined;
			header.remove();
			layers.remove();
			animation.remove();
		}));
		this.renderLayers(layers, editor, store);
		domNode.append(properties.page, ...properties.shapeSections, properties.getExportSection());
		const inspector = store.add(new MutableDisposable<SlideAnimationInspector>());

		const prefix = generateUuid();
		const items = ([
			{ value: 'properties', label: localize('sessions.artifacts.slides.propertiesTab', 'Properties'), panel: domNode },
			{ value: 'animate', label: localize('sessions.artifacts.slides.animate', 'Animate'), panel: animation },
		] as const).map(({ value, label, panel }) => {
			const tabId = prefix + '-' + value;
			panel.id = tabId + '-panel';
			panel.setAttribute('role', 'tabpanel');
			panel.setAttribute('aria-labelledby', tabId);
			return { id: value, value, label, tabId, panelId: panel.id };
		});
		const tabs = store.add(new TabList<Tab>(header, {
			ariaLabel: localize('sessions.artifacts.slides.properties', 'Slide properties'),
			presentation: 'navigation', onActivate: value => show(value),
		}));
		this.tabs = tabs;
		const show = (tab: Tab) => {
			domNode.hidden = tab !== 'properties';
			animation.hidden = tab !== 'animate';
			layers.hidden = domNode.hidden;
			if (animation.hidden) inspector.clear();
			else inspector.value ??= this.instantiation.createInstance(SlideAnimationInspector, animation, editor);
			tabs.setTabs(items, tab);
		};
		show(domNode.hidden ? 'animate' : 'properties');
		store.add(new Button(header, {
			...defaultButtonStyles, icon: Lxicon.close, iconOnly: true, presentation: 'quiet', size: 'small',
			label: localize('sessions.artifacts.slides.closeProperties', 'Close slide properties'),
			onClick: () => { void this.instantiation.get(ICommandService).executeCommand(toggleArtifactDetails); },
		}));
	}

	private renderLayers(section: HTMLDetailsElement, editor: CanvasEditorWidget, store: DisposableStore): void {
		const doc = section.ownerDocument;
		const summary = h(doc, 'summary', {}, localize('sessions.design.layers', 'Layers'));
		appendIcon(Lxicon.chevronRight, summary);
		const list = h(doc, 'div');
		section.append(summary, list);
		store.add(this.instantiation.createInstance(CanvasLayersWidget, list, constObservable(editor), true));

		const sash = store.add(new Sash(section, {
			getHorizontalSashTop: () => section.clientHeight,
			getHorizontalSashWidth: () => section.clientWidth,
		}, { orientation: Orientation.HORIZONTAL }));
		sash.element.setAttribute('aria-label', localize('sessions.artifacts.slides.resizeLayers', 'Resize layers list'));
		let start = defaultLayerHeight;
		let requested = defaultLayerHeight;
		let maximum = maxLayerHeight;
		const resize = (height: number) => {
			requested = clamp(height, minLayerHeight, maxLayerHeight);
			const visible = Math.min(requested, maximum);
			list.style.height = visible + 'px';
			sash.element.setAttribute('aria-valuenow', String(visible));
		};
		sash.element.setAttribute('aria-valuemin', String(minLayerHeight));
		store.add(sash.onDidStart(() => { start = list.clientHeight; }));
		store.add(sash.onDidChange(event => resize(start + event.currentY - event.startY)));
		store.add(sash.onDidReset(() => resize(defaultLayerHeight)));
		store.add(observeResize([this.contentElement], () => {
			// Leave the headers and first four fields visible in short floating panels.
			const height = this.contentElement.clientHeight;
			maximum = clamp(Math.min(Math.floor(height / 2), height - 256), minLayerHeight, maxLayerHeight);
			sash.element.setAttribute('aria-valuemax', String(maximum));
			sash.state = maximum > minLayerHeight ? SashState.Enabled : SashState.Disabled;
			resize(requested);
		}));
		store.add(observeResize([section], () => sash.layout()));
		resize(requested);
	}

	override focus(): void {
		if (this.tabs) this.tabs.focusSelected();
		else super.focus();
	}
}
