import { AccessibilityVerbositySettingId, AccessibleViewProviderId } from '../../../../platform/accessibility/browser/accessibleView.js';
import './canvasViews.css';
import { h } from '../../../../base/browser/dom.js';
import { type DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore, observableFromEvent } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import { registerArtifactProperties, type ArtifactPropertiesOptions, type PropertiesViewPaneConstructor } from '../../artifact/browser/artifactProperties.js';
import type { CanvasKind } from '../../canvas/common/canvasKinds.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import type { ICanvasModeProperties } from './canvasEditorBrowser.js';

interface CanvasPropertiesOptions extends ArtifactPropertiesOptions {
	readonly kind: CanvasKind;
}

export function registerCanvasProperties(pane: PropertiesViewPaneConstructor<CanvasPropertiesOptions>): void {
	registerArtifactProperties(pane, {
		provider: AccessibleViewProviderId.DesignCanvas, verbosity: AccessibilityVerbositySettingId.DesignCanvas,
		show: localize2('sessions.artifacts.showCanvasProperties', 'Show Canvas Properties'),
		hide: localize2('sessions.artifacts.hideCanvasProperties', 'Hide Canvas Properties'),
	});
}

/** The pane borrows the active editor's controls and releases them when hidden. */
export abstract class CanvasPropertiesViewPane extends ViewPane {
	constructor(
		private readonly contribution: CanvasPropertiesOptions,
		container: HTMLElement,
		options: IViewPaneOptions,
		@ICanvasEditorService private readonly editors: ICanvasEditorService,
		@IInstantiationService protected readonly instantiation: IInstantiationService,
	) {
		super(container, options);
		this.contentElement.classList.add('ash-design-properties-view');
		this.contentElement.tabIndex = 0;
		const empty = h(container.ownerDocument, 'p', { className: 'ash-design-panel-message' });
		empty.textContent = localize('sessions.design.propertiesEmpty', 'Select one object to edit its properties.');
		this.contentElement.append(empty);
		const visible = observableFromEvent(this, this.onDidChangeBodyVisibility, () => this.isBodyVisible());
		this._register(autorunWithStore((reader, store) => {
			// Cached panes must never take the active editor's controls from another container.
			if (!visible.read(reader)) return;
			const editor = editors.activeEditor.read(reader);
			if (editor?.workingCopy.kind !== contribution.kind) return;
			const properties = editor.properties.domNode;
			properties.setAttribute('aria-label', localize(contribution.localizationKey, contribution.title));
			this.renderProperties(editor, store);
			this.contentElement.append(properties);
			const exports = editor.properties.getExportSection();
			store.add(toDisposable(() => {
				properties.remove();
				exports.remove();
			}));
			const docked = store.add(new MutableDisposable());
			const refresh = (): void => {
				const mode = this.getModeProperties(editor);
				if (mode) docked.value ??= mode.dockProperties(this.contentElement);
				else docked.clear();
				// Code and playback replace the editable inspector. Export remains available in the same pane.
				const parent = editor.hasProperties ? properties : this.contentElement;
				if (exports.parentElement !== parent) parent.append(exports);
				empty.hidden = editor.hasProperties || !!mode || !exports.hidden;
			};
			store.add(editor.onDidChangeView(refresh));
			refresh();
		}));
	}

	protected renderProperties({ properties }: CanvasEditorWidget, _store: DisposableStore): void {
		properties.domNode.append(properties.page, ...properties.shapeSections);
		if (properties.layoutGuide) properties.domNode.append(properties.layoutGuide);
	}

	protected getModeProperties(_editor: CanvasEditorWidget): ICanvasModeProperties | undefined { return undefined; }

	protected getSectionHelp(editor?: CanvasEditorWidget): string[] {
		const pageView = editor?.workingCopy.pageViewOptions;
		return pageView ? [pageView.propertiesHelp()] : [canvasPropertiesHelp(), canvasSelectionHelp()];
	}

	public getPropertiesHelp(): string {
		const editor = this.editors.activeEditor.get();
		const mode = editor && this.getModeProperties(editor);
		return mode?.propertiesHelp ?? [localize(this.contribution.localizationKey, this.contribution.title), ...this.getSectionHelp(editor)].join('\n\n');
	}

	public override focus(): void {
		const editor = this.editors.activeEditor.get();
		if (editor?.workingCopy.kind === this.contribution.kind && editor.hasProperties && !editor.workingCopy.isBusy) editor.focusProperties();
		else this.contentElement.focus();
	}
}

export function canvasSelectionHelp(): string {
	return [textHelp(), paintHelp(), effectHelp(), vectorNetworkHelp(), vectorHelp()].join('\n\n');
}

function canvasPropertiesHelp(): string {
	return localize('sessions.artifacts.canvasPropertiesHelp', 'With no selection, Page edits the canvas background. Select an object to edit its position, size and appearance. Use Tab to move between fields. Press Enter or Space on a section heading to expand or collapse it.');
}

function effectHelp(): string { return localize('sessions.design.effectsHelp', 'Effects lists shadows and blurs from top to bottom. Use Tab to reach the effect list, then arrow keys to select an effect. Add, duplicate, reorder, hide or remove effects. Each layer supports eight drop shadows, eight inner shadows, one layer blur and one background blur. Shadow settings include X, Y, blur, color and blend mode. Spread is available on rectangles, ellipses and clipped frames with a visible fill. Show shadow behind transparent areas controls the drop-shadow cutout. Layer blur softens the layer and its effects; background blur softens content behind the layer and is visible through transparent fills. Effect styles preserve the entire stack. Changes support undo and redo. Layer and background blur support uniform and progressive modes. Progressive blur has separate start and end radii and positions, including positions outside the layer. Use the percentage fields or Edit blur on canvas. Drag either endpoint; Shift snaps the direction to 45 degrees. Drag the line to move both endpoints. On the canvas, Enter switches endpoints, arrow keys move one pixel, and Shift+arrow keys move ten pixels. Escape cancels an active drag and exits blur editing.'); }
function paintHelp(): string { return localize('sessions.design.paintHelp', 'Appearance lists fills from top to bottom. Add, duplicate, remove, move or hide fills independently. Each fill has its own opacity and blend mode; the Fill color button edits the selected solid paint or gradient stop. Gradients can be linear, radial, angular or diamond. Select a stop to edit its color and position, add or remove stops, or reverse their order. At least two stops remain. On the canvas, drag the origin to move the gradient, or its end and axis handles to change direction and range; Shift snaps direction to 15 degrees. Click the gradient axis to insert a stop, and drag a stop to change position; Control disables percentage snapping. Arrow keys move the active stop by 1%, or 10% with Shift; Delete removes it, and Escape leaves gradient editing. Pass through allows internal blend modes to affect content outside the layer; Normal isolates internal blending. Saving, undo and export preserve paint stacks and blend modes.'); }

function vectorHelp(): string { return localize('sessions.design.vectorHelp', 'Vector editing: press P for Pen. Click to place corners, drag for curves, click the first anchor to close, and press Enter or Escape to finish. Shift constrains angles; Alt moves a handle independently. Enter or double-click a path enters node editing. Shift-click or drag a box to select nodes, use arrow keys to nudge, and Delete to remove nodes. With Pen, click a segment to insert a node without changing its curve. Vector tools provide handle mirroring, corners, smooth points, cut, reverse, join, stroke caps, joins and dashes. Alt+Shift+U/S/I/E combines selected layers using union, subtract, intersect or exclude. Original layers remain editable; Ungroup restores them. Ctrl or Command+E flattens geometry; add Shift to outline a stroke. Escape leaves node editing.'); }
function vectorNetworkHelp(): string { return localize('sessions.design.vectorAppearanceHelp', 'Node corner radius applies to the selected anchors in vector edit mode, or all anchors outside it. Radius is measured in pixels; endpoints use stroke caps. Variable width tool: click a path to add a width point, drag its side handles to change width, and drag its center along the path. Shift-click selects multiple width points; Delete removes them. Control disables snapping. Width profile, Width point position and Width at point provide keyboard access. Variable width is unavailable on branching networks or dashed strokes. Offset vector previews positive expansion or negative contraction with Square or Round joins. Apply offset or Enter confirms one undo step; Cancel offset or Escape restores the original. Corner smoothing applies to the entire layer, from 0 to 100%, with a 60% iOS preset; limited space reduces smoothing first. Stroke alignment can be inside, center or outside; open subpaths stay centered. Start and end can have independent arrows. In vector edit mode, Endpoint style changes only selected open endpoints; junctions have no arrow. Applying a width profile removes arrows and centers the stroke; setting an endpoint style restores uniform width.') + '\n\n' + localize('sessions.design.networkHelp', 'Vector networks: enter vector editing, press P, click any anchor and draw a branch. Click another anchor to connect; click a segment to insert a shared node. Drag when placing a node to bend the new segment. Enter or Escape finishes the current branch. V returns to node selection. Shared nodes move all incident segments; Shift-click selects several nodes and Connect selected nodes joins them. Shift+B or Paint regions enables click-to-paint; Alt-click also toggles region fill. Each region can have its own color. Network segment and Fill region controls provide keyboard access to handles, splitting, deletion and paint. Flatten selection (Alt+Shift+F) turns text into a single editable vector layer. Outline stroke (Ctrl or Command+Alt+O) gives each glyph its own vector layer. Both preserve placement, and Undo restores the text. Allow local font access or use Load font for outlines to supply a matching font file.') + '\n\n' + localize('sessions.design.vectorTopologyHelp', 'Intersection nodes: choose Add intersection nodes to connect crossings, tangencies and overlapping segment endpoints, or use Pen to click a crossing. Merge selected nodes combines anchors at their average position. Drag one anchor onto another to merge there; hold Alt to keep them separate. Simplify vector opens a preview with a strength slider and point count. Apply simplification commits one undo step; Cancel or Escape restores the original. Shift+Delete deletes and heals selected degree-two nodes while retaining endpoints and branch junctions.'); }
function textHelp(): string { return localize('sessions.design.textEditingHelp', 'Press T, then click for auto-width text or drag a fixed-size box. Double-click text, or select its layer and press Enter or F2 to edit. Enter starts a paragraph; Escape or Ctrl/Command+Enter finishes. Select characters to format them in Typography; a caret sets the style for new text. Ctrl/Command+B, I, U toggle bold, italic, underline; A selects all. Typing, paste, formatting and IME use document undo. Auto width grows without wrapping; auto height wraps at the box width; fixed size keeps both dimensions. Typography controls alignment and px or percent spacing. Type details controls paragraphs, lists, decoration, case, wrapping, trim, OpenType features and variable font axes. Font features depend on the installed font. Truncation preserves content; Max lines clears Max height. Selection styles link to local or library styles.'); }

export function canvasLayoutHelp(): string {
	return localize('sessions.design.layoutHelp', 'Layer name renames the selected layer. Arrange duplicates and reorders layers, aligns sibling objects or one object inside its frame, and distributes spacing for three or more siblings. Ctrl or Command+D duplicates; Ctrl or Command+brackets changes stacking order, with Shift to move to the front or back. Shift+A adds auto layout to a frame or wraps sibling selections in a frame. Auto layout arranges children horizontally or vertically with gap, padding and alignment. Frames can hug contents or keep a fixed size; children can fill available space. Choosing Fill container makes that parent dimension fixed; choosing Hug contents makes child sizing fixed on that axis. Width or height edits switch that dimension to fixed. Constraints control child position and size when a free-layout frame resizes. Groups retain proportional sizing and support positional constraints. Use the layer tree to select nested frame children and its keyboard context menu to edit layers. All layout and layer edits can be undone.') + '\n\n' + localize('sessions.design.responsiveLayoutHelp', 'Wrap moves horizontal items into new rows, or vertical items into new columns, when the available space runs out. Line gap controls the space between those lines. Grid uses columns and rows with fixed, hug or fractional fill tracks; clear Rows for automatic rows. Column pixels / fraction and Row pixels / fraction set pixels for fixed tracks or relative shares for fill tracks. Automatic positioning follows layer order; manual positioning preserves empty cells. Grid children can span cells and align inside them. Size limits apply alongside fixed, hug and fill sizing; clear a limit to remove it. Minimum must not exceed maximum. All these controls are keyboard accessible and edits share the same undo history.') + '\n\n' + localize('sessions.design.componentsHelp', 'Components reuse a main component through linked instances. Click to select the component or instance; Ctrl-click or Command-click selects an inner layer. <keybinding:sessions.design.createComponent> creates a component; duplicating a main creates an instance. Components in Shape properties can insert local instances, combine main components as variants, add variants and edit named variant properties. Instance property menus switch variants or swap components while preserving overrides on matching layers. Main edits update instances; instances can override content, appearance and size but cannot add, delete or reorder inherited layers. Reset all overrides or Reset property restores inherited values. Push overrides to main updates the local main and other instances. Go to main component selects the source. Restore main component recovers a deleted source from its instance. <keybinding:sessions.design.detachInstance> detaches the selected instance into a regular frame while preserving nested instance links. Component operations, overrides and variant changes are saved in the design document and can be undone.') + '\n\n' + localize('sessions.design.resourcesHelp', 'Design resources contains Bindings and modes, Variables, Styles and Libraries. Use Tab to reach each section and Enter or Space to expand it. Variables support color, number, string and boolean values, collections, named modes and same-type aliases. Bind property links a selected layer property; Literal value detaches it. Auto inherits the parent mode or the collection default; with no selection, mode changes apply to the page. Create styles from the selection, apply them to layers, or update their definition from a selection. Direct property edits detach the affected binding or style. Layout guides are editing aids and are excluded from artwork exports. Publish library writes a portable library file containing components, styles, variables and image data. Add library enables its published resources. Check updates shows added, changed and removed definitions; expand each change to read its previous and new values. Accept update applies that version while preserving instance overrides. Disabling a library hides it from pickers and keeps existing references. Local resource edits and accepting library updates can be undone.');
}
