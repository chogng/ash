import { h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2, onDidChangeLanguage } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { CanvasEditorContributionContext } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { CanvasStartPicker } from '../../canvasEditor/browser/canvasStartPicker.js';
import { renderCanvasShape } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasTextProperties } from '../../canvasEditor/common/model/canvasText.js';
import './media/slideLayouts.css';

const layouts = [
	{ id: 'title', label: localize2('sessions.artifacts.slides.layoutTitle', 'Title'), quick: true },
	{ id: 'body', label: localize2('sessions.artifacts.slides.layoutBody', 'Title + body'), quick: false },
	{ id: 'bullets', label: localize2('sessions.artifacts.slides.layoutBullets', 'Bullets'), quick: true },
	{ id: 'columns', label: localize2('sessions.artifacts.slides.layoutColumns', 'Two columns'), quick: false },
	{ id: 'image', label: localize2('sessions.artifacts.slides.layoutImage', 'Image + caption'), quick: true },
	{ id: 'blank', label: localize2('sessions.artifacts.slides.layoutBlank', 'Blank'), quick: true },
] as const;
type Layout = typeof layouts[number];

function content(layout: Layout): CanvasShape[] {
	const text = (value: string, x: number, y: number, width: number, fontSize: number, style?: CanvasTextProperties): CanvasShape => ({
		id: generateUuid(), kind: 'text', text: value, x, y, width, height: Math.ceil(fontSize * 1.2), rotation: 0,
		fontSize, textAutoResize: 'height', fill: '#707070', ...style,
	});
	const heading = localize('sessions.design.preset.heading', 'Heading');
	const header = () => text(heading, 84, 72, 1112, 44, { fontWeight: 700, fill: '#161616' });
	switch (layout.id) {
		case 'title': return [
			text(localize('sessions.artifacts.slides.presentationTitle', 'Presentation title'), 84, 280, 1000, 84, { fontWeight: 700, fill: '#161616' }),
			text(localize('sessions.artifacts.slides.subtitle', 'A one-line subtitle for the presentation.'), 84, 402, 1000, 26),
		];
		case 'body': return [
			header(),
			text(localize('sessions.artifacts.slides.body', 'Body copy goes here. Double-click any text to edit it in place.'), 84, 228, 1112, 22),
		];
		case 'bullets': return [
			header(),
			text(localize('sessions.artifacts.slides.points', 'First point\nSecond point\nThird point'), 84, 240, 1112, 26, { listType: 'bullet', lineHeight: 36 }),
		];
		case 'columns': return [
			header(),
			text(heading, 84, 240, 510, 30, { fontWeight: 700 }),
			text(localize('sessions.artifacts.slides.leftColumn', 'Left column copy.'), 84, 294, 510, 22),
			text(heading, 686, 240, 510, 30, { fontWeight: 700 }),
			text(localize('sessions.artifacts.slides.rightColumn', 'Right column copy.'), 686, 294, 510, 22),
		];
		case 'image': return [
			{ id: generateUuid(), kind: 'rectangle', imagePlaceholder: true, x: 274, y: 80, width: 732, height: 466, rotation: 0, fill: '#e8e8e6' },
			text(localize('sessions.artifacts.slides.caption', 'Caption for the image.'), 274, 574, 732, 16, { textAlign: 'center' }),
		];
		case 'blank': return [];
	}
}

function preview(doc: Document, layout: Layout): SVGSVGElement {
	const paper = svg(doc, 'svg', { className: 'ash-slide-layout-preview', attributes: { viewBox: '0 0 1280 720', 'aria-hidden': 'true' } });
	for (const shape of content(layout)) {
		// At thumbnail scale give the sample text enough weight to distinguish each layout.
		const child = renderCanvasShape(shape.kind === 'text' ? {
			...shape, fontSize: shape.fontSize < 20 ? 28 : shape.fontSize * (shape.fontSize < 50 ? 1.45 : 1),
			lineHeight: undefined, fill: shape.textAlign === 'center' ? shape.fill : '#161616',
		} : shape);
		child.removeAttribute('data-shape-id');
		paper.append(child);
	}
	return paper;
}

/** Only the newly added slide can change layout, until an edit or a page switch. */
export class SlideLayoutPicker extends Disposable {
	readonly addSlide: (layout?: Layout) => void;

	constructor(context: CanvasEditorContributionContext, pages: CanvasFrameNavigator,
		create: (children: readonly CanvasShape[], group: object) => void) {
		super();
		const { ownerDocument: doc, workingCopy } = context;
		const { model } = workingCopy;
		const strip = h(doc, 'div', { className: 'ash-slide-layouts', attributes: { role: 'group' } });
		strip.hidden = true;
		let pending: { frame: CanvasShape; group: object; } | undefined;
		const dismiss = () => {
			pending = undefined;
			strip.hidden = true;
		};
		const showLayout = (group: object, layout?: Layout) => {
			const frame = pages.selectedFrame;
			if (!frame) { return; }
			if (context.getTool() !== CanvasTool.Select) { context.setTool(CanvasTool.Select); }
			// Add slide starts with an empty canvas. Choosing Blank explicitly finishes the choice.
			if (layout?.id === 'blank') {
				dismiss();
			} else {
				pending = { frame, group };
				strip.hidden = false;
				if (!layout) { strip.scrollLeft = 0; }
				for (const { button, preset } of buttons) {
					button.checked = preset === layout;
					if (preset === layout) { button.element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }
				}
			}
			const first = frame.children.find(shape => shape.kind === 'text');
			if (first) { context.editText(first.id); }
			else { context.focusCanvas(); }
		};
		this.addSlide = layout => {
			if (workingCopy.isBusy || pages.isPresenting) { return; }
			context.finishEditing();
			const group = {};
			create(layout ? content(layout) : [], group);
			showLayout(group, layout);
		};
		const choose = (layout: Layout) => {
			if (!pending || workingCopy.isBusy || pages.isPresenting) { return; }
			// Finishing an IME composition can itself commit the first edit.
			context.finishEditing();
			if (!pending || pending.frame !== pages.selectedFrame) { return; }
			const { frame, group } = pending;
			const children = content(layout);
			model.applyEdit(model.value.shapes.map(shape => shape === frame ? { ...shape, children } : shape), undefined, undefined, group);
			showLayout(group, layout);
		};
		const start = this._register(new CanvasStartPicker(doc, localize2('sessions.artifacts.slides.chooseFirst', 'Choose a first slide.'),
			layouts.filter(layout => layout.quick), layout => preview(doc, layout), this.addSlide));
		start.element.classList.add('ash-slides-empty');
		const buttons = layouts.map(preset => {
			const button = this._register(new Button(strip, {
				...defaultButtonStyles, presentation: 'quiet', label: preset.label.value,
				onClick: () => choose(preset),
			}));
			return { button, preset };
		});
		const updateLabels = () => {
			strip.setAttribute('aria-label', localize('sessions.artifacts.slides.layout', 'Slide layout'));
			for (const { button, preset } of buttons) {
				button.label = preset.label.value;
				button.element.querySelector('svg')?.remove();
				button.element.prepend(preview(doc, preset));
			}
		};
		this._register(onDidChangeLanguage(updateLabels));
		updateLabels();
		context.canvasDomNode.after(start.element, strip);
		const updatePage = () => {
			dismiss();
			const hasPage = !!pages.selectedId;
			context.editorDomNode.classList.toggle('ash-slides-has-page', hasPage);
			start.element.hidden = hasPage;
		};
		const updateBusy = () => {
			start.enabled = !workingCopy.isBusy;
			for (const { button } of buttons) { button.enabled = !workingCopy.isBusy; }
		};
		this._register(pages.onDidChangeSelection(updatePage));
		this._register(model.onDidChange(dismiss));
		this._register(workingCopy.onDidChange(updateBusy));
		updatePage();
		updateBusy();
	}
}
