import { svg as createSvg, addDisposableListener, h } from '../../../../base/browser/dom.js';
import type { ICanvasEditor, ICanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { CanvasOverride, CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../canvas/common/model/canvasShapes.js';
import { getCanvasResourceCatalog, type CanvasResources, type CanvasBindableProperty, canvasPropertyTypes, supportsCanvasProperty, getCanvasProperty, type CanvasLibrary, type CanvasStyleKind, type CanvasVariableType } from '../../canvas/common/model/canvasResources.js';
import { restoreFocus } from '../../../../base/browser/focus.js';
import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Color } from '../../../../base/common/color.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { checkDesignSystemVersion, IDesignSystemService } from '../../designSystem/common/designSystem.js';
import { createCanvasColorPicker, propertyFieldGroup, propertySelectStyles } from '../../canvasEditor/browser/properties/canvasPropertyFields.js';
import { describeCanvasEffect } from '../../canvas/common/model/canvasEffects.js';
import { canvasExportBounds } from '../../canvas/browser/rendering/canvasRenderBounds.js';
import { CanvasStillView } from '../../canvas/browser/rendering/still/canvasStillView.js';
import { designShadowValues } from '../../designSystem/common/designTokens.js';

/** Only editor choices live here; all definitions, links and accepted versions belong to the document. */
export class DesignResourceProperties extends Disposable implements ICanvasEditorContribution {
	public readonly components: HTMLDetailsElement;
	private readonly componentFields: HTMLElement;
	public readonly resources: HTMLDetailsElement;
	private readonly fields: HTMLElement;
	private readonly controls = this._register(new DisposableStore());
	private collectionId = '';
	private variableId = '';
	private variableType: CanvasVariableType = 'color';
	private property: CanvasBindableProperty = 'fill';
	private styleKind: CanvasStyleKind = 'fill';
	private styleId = '';
	private revision = '';
	private selectedIds?: ReadonlySet<string>;
	constructor(
		private readonly editor: ICanvasEditor,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const { ownerDocument } = editor;
		const section = (title: string, fields: HTMLElement, open: boolean) => h(ownerDocument, 'details', {
			className: open ? 'ash-design-property-section' : 'ash-design-property-section ash-design-resources', properties: { open },
		}, h(ownerDocument, 'summary', {}, title, h(ownerDocument, 'span', { className: 'ash-design-property-disclosure', attributes: { 'aria-hidden': 'true' } })), fields);
		this.componentFields = h(ownerDocument, 'div', { className: 'ash-design-property-fields ash-design-component-fields' });
		this.fields = h(ownerDocument, 'div', { className: 'ash-design-resource-fields' });
		this.components = section(localize('sessions.design.components', 'Components'), this.componentFields, true);
		this.resources = section(localize('sessions.design.resources', 'Design resources'), this.fields, false);
	}

	public afterRender(): void {
		if (this.resources.parentElement) this.update();
	}

	public update(force = false): void {
		const { workingCopy, selection, commands } = this.editor;
		const document = workingCopy.model.value;
		const resources = commands.resources.value;
		const revision = `${workingCopy.model.version}:${workingCopy.isBusy}:${workingCopy.libraries.revision}`;
		if (!force && revision === this.revision && this.selectedIds === selection.ids) return;
		this.revision = revision;
		this.selectedIds = selection.ids;
		const active = this.editor.ownerDocument.activeElement;
		const focused = this.componentFields.contains(active) ? this.componentFields : this.fields;
		const key = active && focused.contains(active) ? active.getAttribute('data-resource-control') : undefined;
		const index = key ? [...focused.querySelectorAll('[data-resource-control]')].indexOf(active!) : -1;
		const open = new Set([...this.fields.querySelectorAll<HTMLDetailsElement>('details[open]')].map(detail => detail.dataset.resourceSection ?? ''));
		this.controls.clear();
		this.fields.replaceChildren();
		this.componentFields.replaceChildren();
		this.renderComponents();
		const shape = selection.singleShape;
		const catalog = getCanvasResourceCatalog(resources, true);
		const sourceNames = new Map<string, string>();
		for (const { document, name } of resources.libraries) {
			for (const item of document.resources?.variables ?? []) sourceNames.set(item.id, name);
			for (const item of document.resources?.styles ?? []) sourceNames.set(item.id, name);
		}
		const qualifiedName = (item: { id: string; name: string; }) => sourceNames.has(item.id) ? `${sourceNames.get(item.id)} / ${item.name}` : item.name;
		const bindings = this.section('bindings', localize('sessions.design.resourceBindings', 'Bindings and modes'), open);
		if (shape) {
			const properties = (Object.keys(canvasPropertyTypes) as CanvasBindableProperty[]).filter(property => supportsCanvasProperty(shape, property));
			if (!properties.includes(this.property)) { this.property = 'fill'; }
			this.select(bindings, 'property', localize('sessions.design.bindProperty', 'Bind property'), this.property, properties.map(property => [property, canvasPropertyLabel(property)]), value => { this.property = value as CanvasBindableProperty; this.update(true); });
			const variables = catalog.variables.filter(variable => variable.type === canvasPropertyTypes[this.property]);
			const styleVariable = getCanvasResourceCatalog(resources).styles.find(style => shape.styleBindings?.[style.kind] === style.id && style.bindings?.[this.property])?.bindings?.[this.property];
			const currentId = shape.bindings?.[this.property] ?? (styleVariable ? '@style' : '');
			const choices: [string, string][] = [['', localize('sessions.design.literalValue', 'Literal value')], ...variables.map(variable => [variable.id, qualifiedName(variable)] as [string, string])];
			if (styleVariable) { choices.push(['@style', localize('sessions.design.fromStyle', 'From style: {0}', getCanvasResourceCatalog(resources).variables.find(variable => variable.id === styleVariable)?.name ?? localize('sessions.design.variable', 'Variable'))]); }
			if (currentId && currentId !== '@style' && !variables.some(variable => variable.id === currentId)) { choices.push([currentId, localize('sessions.design.unavailableResource', 'Unavailable resource (last value retained)')]); }
			this.select(bindings, 'binding', localize('sessions.design.variable', 'Variable'), currentId, choices, value => commands.resources.bind(selection.ids, this.property, value === '@style' ? '' : value, value === '@style'));
		}
		for (const collection of catalog.collections) {
			this.select(bindings, `mode:${collection.id}`, localize('sessions.design.collectionMode', '{0} mode', collection.name), (shape ? shape.variableModes : resources.modes)?.[collection.id] ?? '', [['', localize('sessions.design.inheritMode', 'Auto (inherit mode)')], ...collection.modes.map(mode => [mode.id, mode.name] as const)], value => commands.resources.setMode(selection.ids, collection.id, value));
		}
		if (!shape && !catalog.collections.length) { bindings.append(h(this.editor.ownerDocument, 'p', {}, localize('sessions.design.resourcesStart', 'Create a variable collection, or add a library to reuse its variables, styles and components.'))); }

		const variables = this.section('variables', localize('sessions.design.variables', 'Variables'), open);
		this.button(variables, 'addCollection', localize('sessions.design.createCollection', 'Create collection'), () => { this.collectionId = commands.resources.addCollection(unique(localize('sessions.design.collection', 'Collection'), resources.collections.map(collection => collection.name))); this.update(true); });
		const collection = resources.collections.find(collection => collection.id === this.collectionId) ?? resources.collections[0];
		if (collection) {
			this.collectionId = collection.id;
			this.select(variables, 'collection', localize('sessions.design.collection', 'Collection'), collection.id, resources.collections.map(collection => [collection.id, collection.name]), value => { this.collectionId = value; this.variableId = ''; this.update(true); });
			this.input(variables, 'collectionName', localize('sessions.design.collectionName', 'Collection name'), collection.name, value => commands.resources.renameCollection(collection.id, this.name(value)));
			this.button(variables, 'deleteCollection', localize('sessions.design.deleteVariableCollection', 'Delete collection'), () => commands.resources.deleteCollection(collection.id));
			this.select(variables, 'defaultMode', localize('sessions.design.defaultMode', 'Default'), collection.defaultMode, collection.modes.map(mode => [mode.id, mode.name]), value => commands.resources.setDefaultMode(collection.id, value));
			for (const mode of collection.modes) {
				this.input(variables, `modeName:${mode.id}`, localize('sessions.design.modeName', 'Mode name: {0}', mode.name), mode.name, value => { const name = this.name(value); if (collection.modes.some(other => other.id !== mode.id && other.name === name)) { this.invalid(); } commands.resources.renameMode(collection.id, mode.id, name); });
				if (collection.modes.length > 1) { this.button(variables, `deleteMode:${mode.id}`, localize('sessions.design.deleteMode', 'Delete mode: {0}', mode.name), () => commands.resources.deleteMode(collection.id, mode.id)); }
			}
			this.button(variables, 'addMode', localize('sessions.design.addMode', 'Add mode'), () => commands.resources.addMode(collection.id, unique(localize('sessions.design.mode', 'Mode'), collection.modes.map(mode => mode.name))));
			this.select(variables, 'type', localize('sessions.design.variableType', 'Variable type'), this.variableType, Object.entries(typeLabels()), value => { this.variableType = value as CanvasVariableType; });
			const local = resources.variables.filter(variable => variable.collectionId === collection.id);
			this.button(variables, 'addVariable', localize('sessions.design.createVariable', 'Create variable'), () => { this.variableId = commands.resources.addVariable(collection.id, unique(localize('sessions.design.variable', 'Variable'), local.map(variable => variable.name)), this.variableType); this.update(true); });
			const variable = local.find(variable => variable.id === this.variableId) ?? local[0];
			if (variable) {
				this.variableId = variable.id;
				this.select(variables, 'editVariable', localize('sessions.design.editVariable', 'Edit variable'), variable.id, local.map(variable => [variable.id, variable.name]), value => { this.variableId = value; this.update(true); });
				this.input(variables, 'variableName', localize('sessions.design.variableName', 'Variable name'), variable.name, value => commands.resources.renameVariable(variable.id, this.name(value)));
				for (const mode of collection.modes) {
					const value = variable.values[mode.id];
					const alias = typeof value === 'object' ? value.alias : '';
					this.select(variables, `alias:${mode.id}`, localize('sessions.design.valueSource', '{0}: value source', mode.name), alias, [['', localize('sessions.design.literalValue', 'Literal value')], ...catalog.variables.filter(other => other.type === variable.type && other.id !== variable.id).map(other => [other.id, other.name] as const)], id => commands.resources.setVariableValue(variable.id, mode.id, id ? { alias: id } : variable.type === 'color' ? '#808080' : variable.type === 'number' ? 16 : variable.type === 'boolean' ? true : ''));
					if (!alias) {
						const label = localize('sessions.design.modeValue', '{0}: value', mode.name);
						if (variable.type === 'boolean') { this.select(variables, `value:${mode.id}`, label, String(value), [['true', localize('sessions.design.true', 'True')], ['false', localize('sessions.design.false', 'False')]], value => commands.resources.setVariableValue(variable.id, mode.id, value === 'true')); }
						else if (variable.type === 'color') { this.color(variables, `value:${mode.id}`, label, String(value), value => commands.resources.setVariableValue(variable.id, mode.id, value)); }
						else {
							this.input(variables, `value:${mode.id}`, label, String(value), value => {
								commands.resources.setVariableValue(variable.id, mode.id, variable.type === 'number' ? this.numeric(value) : value);
							}, variable.type === 'number' ? 'number' : 'text');
						}
					}
				}
				this.button(variables, 'deleteVariable', localize('sessions.design.deleteVariable', 'Delete variable'), () => commands.resources.deleteVariable(variable.id));
			}
		}

		const styles = this.section('styles', localize('sessions.design.styles', 'Styles'), open);
		this.select(styles, 'styleKind', localize('sessions.design.styleType', 'Style type'), this.styleKind, Object.entries(styleLabels()), value => { this.styleKind = value as CanvasStyleKind; this.styleId = ''; this.update(true); });
		const applicable = !!shape && (this.styleKind !== 'text' || shape.kind === 'text') && (this.styleKind !== 'grid' || shape.kind === 'frame');
		if (shape && applicable) {
			this.appearance(styles, shape);
			const available = catalog.styles.filter(style => style.kind === this.styleKind);
			const current = shape.styleBindings?.[this.styleKind] ?? '';
			const choices: [string, string][] = [['', localize('sessions.design.noStyle', 'No style')], ...available.map(style => [style.id, qualifiedName(style)] as [string, string])];
			if (current && !available.some(style => style.id === current)) { choices.push([current, localize('sessions.design.unavailableResource', 'Unavailable resource (last value retained)')]); }
			this.select(styles, 'applyStyle', localize('sessions.design.applyStyle', 'Apply style'), current, choices, value => { this.styleId = value; commands.resources.applyStyle(selection.ids, this.styleKind, value); });
			this.button(styles, 'createStyle', localize('sessions.design.createStyle', 'Create style from selection'), () => { this.styleId = commands.resources.createStyle(shape, this.styleKind, unique(styleLabels()[this.styleKind], resources.styles.map(style => style.name))); this.update(true); });
		}
		const localStyles = resources.styles.filter(style => style.kind === this.styleKind);
		const style = localStyles.find(style => style.id === this.styleId) ?? localStyles[0];
		if (style) {
			this.styleId = style.id;
			this.select(styles, 'editStyle', localize('sessions.design.editStyle', 'Edit style'), style.id, localStyles.map(style => [style.id, style.name]), value => { this.styleId = value; this.update(true); });
			this.input(styles, 'styleName', localize('sessions.design.styleName', 'Style name'), style.name, value => commands.resources.renameStyle(style.id, this.name(value)));
			if (shape && applicable) { this.button(styles, 'updateStyle', localize('sessions.design.updateStyle', 'Update style from selection'), () => commands.resources.updateStyle(style.id, shape)); }
			this.button(styles, 'deleteStyle', localize('sessions.design.deleteStyle', 'Delete style'), () => commands.resources.deleteStyle(style.id));
		}

		const libraries = this.section('libraries', localize('sessions.design.libraries', 'Libraries'), open);
		this.button(libraries, 'publish', localize('sessions.design.publishLibrary', 'Publish library'), () => workingCopy.libraries.publish());
		this.button(libraries, 'addLibrary', localize('sessions.design.addLibrary', 'Add library'), () => workingCopy.libraries.add());
		const systems = this.instantiation.getOptional(IDesignSystemService);
		if (systems) {
			this.button(libraries, 'useDesignSystems', localize('sessions.design.useSystems', 'Use design systems'), () => this.chooseSystems(systems));
			this.button(libraries, 'manageDesignSystems', localize('sessions.design.manageSystems', 'Manage design systems'), () => this.instantiation.get(ICommandService).executeCommand('sessions.manage.design'));
		}
		for (const library of resources.libraries) {
			libraries.append(h(this.editor.ownerDocument, 'p', { className: 'ash-design-resource-name' }, library.name));
			this.select(libraries, `enabled:${library.id}`, localize('sessions.design.libraryAvailability', '{0}: availability', library.name), String(library.enabled), [['true', localize('sessions.design.libraryEnabled', 'Enabled')], ['false', localize('sessions.design.libraryDisabled', 'Disabled (keep existing references)')]], value => commands.resources.setLibraryEnabled(library.id, value === 'true'));
			this.button(libraries, `check:${library.id}`, localize('sessions.design.checkLibrary', 'Check updates: {0}', library.name), () => workingCopy.libraries.checkUpdate(library.id));
			const update = workingCopy.libraries.getUpdate(library);
			if (update) {
				libraries.append(h(this.editor.ownerDocument, 'p', { attributes: { role: 'status' } }, localize('sessions.design.libraryUpdateAvailable', 'Review the published changes before updating {0}.', library.name)));
				for (const { id, old, next } of libraryChanges.get(library).get(update)) {
					const change = h(this.editor.ownerDocument, 'details', { className: 'ash-design-resource-change', attributes: { 'data-resource-section': `change:${id}` }, properties: { open: open.has(`change:${id}`) } }, h(this.editor.ownerDocument, 'summary', {}, localize('sessions.design.libraryChange', '{0}: {1}', next?.name ?? old?.name ?? id, !old ? localize('sessions.design.added', 'Added') : !next ? localize('sessions.design.removed', 'Removed') : localize('sessions.design.changed', 'Changed'))), h(this.editor.ownerDocument, 'pre', {}, localize('sessions.design.libraryBeforeAfter', 'Before:\n{0}\n\nAfter:\n{1}', old?.description ?? localize('sessions.design.noResource', 'Not present'), next?.description ?? localize('sessions.design.noResource', 'Not present'))));
					if (old?.shape || next?.shape) {
						const show = () => {
							if (!change.open || change.querySelector('.ash-design-library-previews')) return;
							const previews = h(this.editor.ownerDocument, 'div', { className: 'ash-design-library-previews' });
							if (old?.shape) previews.append(this.preview(old.shape, library, localize('sessions.design.before', 'Before')));
							if (next?.shape) previews.append(this.preview(next.shape, update, localize('sessions.design.after', 'After')));
							change.append(previews);
						};
						this.controls.add(addDisposableListener(change, 'toggle', show));
						show();
					}
					libraries.append(change);
				}
				this.button(libraries, `accept:${library.id}`, localize('sessions.design.acceptLibraryUpdate', 'Accept update: {0}', library.name), () => workingCopy.libraries.acceptUpdate(library.id));
			}
		}
		if (key) {
			const controls = [...focused.querySelectorAll<HTMLElement>('[data-resource-control]')];
			restoreFocus(controls.find(control => control.dataset.resourceControl === key) ?? controls[Math.min(index, controls.length - 1)]);
		}
	}

	private renderComponents(): void {
		const { workingCopy, selection, commands: { components: commands } } = this.editor;
		const fields = this.componentFields;
		const variantInput = (key: string, label: string, value: string, change: (value: string) => boolean) => {
			const input = this.input(fields, key, label, value, next => {
				if (!change(next.trim())) {
					throw new Error(localize('sessions.design.invalidVariantProperty', 'Use a non-empty, unique property name and a unique combination of variant values.'));
				}
			});
			input.maxLength = 256;
		};
		const selected = selection.singleShape;
		const frame = selected?.kind === 'frame' ? selected : undefined;
		const main = selected ? commands.getMain(selected.id) : undefined;
		const instance = selected ? commands.getInstance(selected.id) : undefined;
		const set = main ? commands.getSet(main.id) : frame?.component?.kind === 'set' ? frame : undefined;
		const mains = commands.mains;
		this.components.hidden = !selected && !selection.ids.size && !mains.length;
		const select = (id: string | undefined): void => { if (id) { selection.set([id]); this.editor.renderShapes(); } };
		if (selection.plan.component) {
			this.button(fields, 'create', localize('sessions.design.createComponent', 'Create component'), () => select(commands.create(selection.ids)));
		}
		if (selection.plan.componentSet) {
			this.button(fields, 'combine', localize('sessions.design.combineVariants', 'Combine as variants'), () => select(commands.combine(selection.ids)));
		}
		if (frame?.component) {
			this.button(fields, 'insert', localize('sessions.design.createInstance', 'Create instance'), () => select(commands.createInstance(frame.id)));
			this.button(fields, 'variant', localize('sessions.design.addVariant', 'Add variant'), () => select(commands.addVariant(frame.id)));
		}
		if (instance && selected) {
			fields.append(h(this.editor.ownerDocument, 'span', { className: 'ash-design-property-wide' }, main ? localize('sessions.design.instanceOf', 'Instance of {0}', main.name || localize('sessions.design.component', 'Component')) : localize('sessions.design.missingMain', 'Main component is missing')));
			if (main) {
				if (commands.isLocal(main.id)) { this.button(fields, 'main', localize('sessions.design.goToMain', 'Go to main component'), () => select(main.id)); }
				this.button(fields, 'reset', localize('sessions.design.resetOverrides', 'Reset all overrides'), () => commands.reset(selected.id));
				const push = frame?.instance && commands.preparePush(frame.id);
				if (push) this.button(fields, 'push', localize('sessions.design.pushOverrides', 'Push overrides to main'), push);
			} else { this.button(fields, 'restore', localize('sessions.design.restoreMain', 'Restore main component'), () => select(commands.restore(instance.id))); }
			if (frame?.instance) {
				if (!selection.plan.hasInstanceChild) { this.button(fields, 'detach', localize('sessions.design.detachInstance', 'Detach instance'), () => commands.detach(frame.id)); }
				const candidates = commands.swapTargets(frame.id, mains);
				this.select(fields, 'swap', localize('sessions.design.swapInstance', 'Swap instance'), frame.instance.componentId, candidates.map(source => [source.id, componentLabel(source)]), value => commands.swap(frame.id, value));
				if (set?.component?.kind === 'set' && main?.component?.kind === 'main') {
					for (const property of set.component.properties) {
						const values = [...new Set(set.children.flatMap(child => child.kind === 'frame' && child.component?.kind === 'main' ? [child.component.variant![property]] : []))];
						this.select(fields, `variant:${property}`, localize('sessions.design.variantChoice', 'Variant: {0}', property), main.component.variant![property], values.map(value => [value, value]), value => commands.selectVariant(frame.id, property, value));
					}
				}
			}
			const overrides = [...new Set(flattenCanvasShapes([selected]).flatMap(shape => shape.overrides ?? []))];
			if (main && overrides.length) {
				this.select(fields, 'resetField', localize('sessions.design.resetProperty', 'Reset property'), '', [['', localize('sessions.design.chooseOverride', 'Choose an override')], ...overrides.map(field => [field, overrideLabel(field, workingCopy.model.value.resources)] as const)], value => { if (value) { commands.reset(selected.id, value as CanvasOverride); } });
			}
		}
		if (!instance && set?.component?.kind === 'set') {
			const properties = set.component.properties;
			for (const property of properties) {
				variantInput(`property:${property}`, localize('sessions.design.variantPropertyName', 'Property name: {0}', property), property, value => commands.setProperties(set.id, properties.map(name => name === property ? value : name), [property, value]));
				if (properties.length > 1) { this.button(fields, `remove:${property}`, localize('sessions.design.removeVariantProperty', 'Remove {0}', property), () => { if (!commands.setProperties(set.id, properties.filter(name => name !== property))) { status(localize('sessions.design.ambiguousVariants', 'Each variant must have a unique combination of property values.')); } }); }
				if (frame?.component?.kind === 'main') { variantInput(`value:${property}`, localize('sessions.design.variantValue', 'Value: {0}', property), frame.component.variant![property], value => commands.setVariantValue(frame.id, property, value)); }
			}
			this.button(fields, 'addProperty', localize('sessions.design.addVariantProperty', 'Add variant property'), () => {
				let index = properties.length + 1;
				let name = localize('sessions.design.variantPropertyNumber', 'Property {0}', index);
				while (properties.includes(name)) { name = localize('sessions.design.variantPropertyNumber', 'Property {0}', ++index); }
				commands.setProperties(set.id, [...properties, name]);
			});
		}
		if (!instance && mains.length) {
			this.select(fields, 'library', localize('sessions.design.insertComponent', 'Insert component'), '', [['', localize('sessions.design.chooseComponent', 'Choose a component')], ...mains.map(source => [source.id, componentLabel(source)] as const)], value => { if (value) { select(commands.createInstance(value)); } });
		}
	}

	private async chooseSystems(systems: IDesignSystemService): Promise<void> {
		const version = this.editor.workingCopy.model.version;
		const current = () => !this.isDisposed && this.resources.isConnected && !this.editor.workingCopy.isDisposed && !this.editor.workingCopy.isBusy && this.editor.workingCopy.model.version === version;
		const catalog = await systems.load(true);
		if (!current()) return;
		if (!catalog.systems.length) {
			await this.instantiation.get(ICommandService).executeCommand('sessions.manage.design');
			return;
		}
		const installed = this.editor.commands.resources.value.libraries;
		const choices = catalog.systems.map(({ library }) => ({
			library, label: library.name,
			description: installed.some(item => item.id === library.id && item.enabled) ? localize('sessions.design.alreadyInstalled', 'In this document')
				: library.id === catalog.defaultId ? localize('sessions.design.defaultSystem', 'Default') : undefined,
		}));
		const selected = await this.instantiation.get(IQuickInputService).pick(choices, {
			canPickMany: true, sortByLabel: false, placeHolder: localize('sessions.design.pickSystems', 'Add design systems to this document'),
		});
		if (!selected?.length || !current()) return;
		const additions = selected.filter(({ library }) => !installed.some(item => item.id === library.id && item.enabled));
		if (!additions.length) return;
		const latest = await systems.load(true);
		if (!current()) return;
		for (const { library } of additions) checkDesignSystemVersion(latest, library);
		this.editor.commands.resources.installDesignSystems(additions.map(item => item.library));
	}
	private preview(shape: CanvasShape, library: CanvasLibrary, caption: string): HTMLElement {
		const doc = this.editor.ownerDocument;
		const svg = createSvg(doc, 'svg');
		const bounds = canvasExportBounds([shape], 8);
		svg.setAttribute('viewBox', `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);
		svg.setAttribute('aria-hidden', 'true');
		const view = this.controls.add(new CanvasStillView(svg));
		view.show([shape], this.editor.workingCopy.libraries.getImageSources(library), bounds, 480 / Math.max(bounds.width, bounds.height));
		return h(doc, 'figure', {}, h(doc, 'figcaption', {}, caption), svg);
	}

	private appearance(parent: HTMLElement, shape: CanvasShape): void {
		const edit = (patch: Partial<CanvasShape>): void => this.editor.commands.updateShape({ ...shape, ...patch } as CanvasShape);
		this.select(parent, 'visible', localize('sessions.design.visibility', 'Visibility'), String(shape.visible !== false), [['true', localize('sessions.design.visible', 'Visible')], ['false', localize('sessions.design.hidden', 'Hidden')]], value => edit({ visible: value === 'true' }));
		this.input(parent, 'opacity', localize('sessions.design.layerOpacity', 'Layer opacity (0–1)'), String(shape.opacity ?? 1), value => edit({ opacity: this.numeric(value, 0, 1) }), 'number');
		if (this.styleKind === 'grid' && shape.kind === 'frame') {
			const guide = shape.layoutGuide ?? { size: 8, color: '#ff000040' };
			this.input(parent, 'guideSize', localize('sessions.design.guideSize', 'Layout guide size'), String(guide.size), value => edit({ layoutGuide: { ...guide, size: this.numeric(value, 0.001) } }), 'number');
			this.color(parent, 'guideColor', localize('sessions.design.guideColor', 'Layout guide color'), guide.color, value => edit({ layoutGuide: { ...guide, color: value } }));
			this.button(parent, 'toggleGuide', shape.layoutGuide ? localize('sessions.design.removeGuide', 'Remove layout guide') : localize('sessions.design.addGuide', 'Add layout guide'), () => edit({ layoutGuide: shape.layoutGuide ? undefined : guide }));
		}
	}
	private section(key: string, label: string, open: ReadonlySet<string>): HTMLElement {
		const fields = h(this.editor.ownerDocument, 'div', { className: 'ash-design-resource-controls' });
		this.fields.append(h(this.editor.ownerDocument, 'details', { attributes: { 'data-resource-section': key }, properties: { open: open.has(key) } }, h(this.editor.ownerDocument, 'summary', {}, label), fields)); return fields;
	}
	private run(action: () => unknown): void { if (this.editor.workingCopy.isBusy) { return; } try { const result = action(); if (result instanceof Promise) { void result.catch(error => status(String(error))); } } catch (error) { status(String(error)); this.update(true); } }
	private button(parent: HTMLElement, key: string, label: string, action: () => unknown): void {
		const button = this.controls.add(new Button(parent, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label,
			onClick: () => this.run(action),
		})); button.enabled = !this.editor.workingCopy.isBusy; button.element.dataset.resourceControl = key;
	}
	private select(parent: HTMLElement, key: string, label: string, value: string, choices: readonly (readonly [string, string])[], change: (value: string) => unknown): void {
		const { field } = propertyFieldGroup(parent, label, parent === this.componentFields);
		const options = choices.map(([id, text]) => ({ value: id, label: text }));
		const selectedValue = options.some(option => option.value === value) ? value : options[0]?.value;
		const control = this.controls.add(new SelectBox(field, {
			ariaLabel: label, presentation: 'field', compactIndicator: true, options, selectedValue,
			enabled: !this.editor.workingCopy.isBusy,
		}, propertySelectStyles));
		control.element.querySelector<HTMLElement>('[role="combobox"]')?.setAttribute('data-resource-control', key);
		this.controls.add(control.onDidSelect(({ value: next }) => this.run(() => change(next))));
	}
	private color(parent: HTMLElement, key: string, label: string, value: string, change: (value: string) => unknown): void {
		const { field } = propertyFieldGroup(parent, label, parent === this.componentFields);
		const widget = this.controls.add(createCanvasColorPicker(this.instantiation, this.editor.ownerDocument, { color: label, value: label, compact: true, opacity: localize('sessions.design.colorOpacity', '{0}: opacity (%)', label) }));
		widget.setColor(Color.Format.CSS.parseHex(value)!); widget.enabled = !this.editor.workingCopy.isBusy;
		field.append(widget.domNode);
		for (const [index, element] of [...widget.domNode.querySelectorAll('button, input')].entries()) { element.setAttribute('data-resource-control', index === 1 ? key : `${key}:${index === 0 ? 'swatch' : 'opacity'}`); }
		this.controls.add(widget.onDidCommitColor(color => this.run(() => change(Color.Format.CSS.formatHexA(color, true)))));
	}

	private input(parent: HTMLElement, key: string, label: string, value: string, change: (value: string) => unknown, type = 'text'): HTMLInputElement {
		const { field } = propertyFieldGroup(parent, label, parent === this.componentFields);
		const box = this.controls.add(new InputBox(field, {
			presentation: 'compact', type: type === 'number' ? 'number' : 'text', ariaLabel: label,
			enabled: !this.editor.workingCopy.isBusy,
		}));
		const input = box.inputElement;
		input.dataset.resourceControl = key;
		if (type === 'number') box.step = 'any';
		box.value = value;
		this.controls.add(addDisposableListener(input, 'input', () => { input.setCustomValidity(''); box.showValidation(''); }));
		this.controls.add(addDisposableListener(input, 'change', () => {
			if (this.editor.workingCopy.isBusy) return;
			try { change(input.value); }
			catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				input.setCustomValidity(message);
				box.showValidation(message);
				status(message);
			}
		}));
		return input;
	}
	private name(value: string): string { if (!value.trim() || value.trim().length > 256) { this.invalid(); } return value.trim(); }
	private numeric(value: string, min = -Infinity, max = Infinity): number { const number = Number(value); if (!value.trim() || !Number.isFinite(number) || number < min || number > max) { this.invalid(); } return number; }
	private invalid(): never { throw new TypeError(localize('sessions.design.invalidResourceValue', 'Enter a valid value. Names must be non-empty and unique; colors use six or eight hex digits.')); }
}
function unique(base: string, names: readonly string[]): string { let name = base; let index = 1; while (names.includes(name)) { name = `${base} ${++index}`; } return name; }
function typeLabels(): Record<CanvasVariableType, string> { return { color: localize('sessions.design.colorVariable', 'Color'), number: localize('sessions.design.numberVariable', 'Number'), string: localize('sessions.design.stringVariable', 'String'), boolean: localize('sessions.design.booleanVariable', 'Boolean') }; }
function styleLabels(): Record<CanvasStyleKind, string> { return { fill: localize('sessions.design.fillStyle', 'Paint style'), text: localize('sessions.design.textStyle', 'Text style'), effect: localize('sessions.design.effectStyle', 'Effect style'), grid: localize('sessions.design.gridStyle', 'Layout guide style') }; }

function canvasPropertyLabel(property: CanvasBindableProperty): string {
	const labels: Record<CanvasBindableProperty, string> = {
		fill: localize('sessions.design.fill', 'Fill'), width: localize('sessions.design.width', 'Width'), height: localize('sessions.design.height', 'Height'), opacity: localize('sessions.design.opacity', 'Opacity'), visible: localize('sessions.design.visibility', 'Visibility'), text: localize('sessions.design.text', 'Text'), fontFamily: localize('sessions.design.fontFamily', 'Font family'), fontSize: localize('sessions.design.fontSize', 'Font size'), fontWeight: localize('sessions.design.fontWeight', 'Font weight'), lineHeight: localize('sessions.design.lineHeight', 'Line height'), letterSpacing: localize('sessions.design.letterSpacing', 'Letter spacing'), strokeWidth: localize('sessions.design.strokeWidth', 'Stroke width'), minWidth: localize('sessions.design.minWidth', 'Min width'), maxWidth: localize('sessions.design.maxWidth', 'Max width'), minHeight: localize('sessions.design.minHeight', 'Min height'), maxHeight: localize('sessions.design.maxHeight', 'Max height'), gap: localize('sessions.design.gap', 'Gap'), crossGap: localize('sessions.design.lineGap', 'Line gap'), paddingTop: localize('sessions.design.paddingTop', 'Padding top'), paddingRight: localize('sessions.design.paddingRight', 'Padding right'), paddingBottom: localize('sessions.design.paddingBottom', 'Padding bottom'), paddingLeft: localize('sessions.design.paddingLeft', 'Padding left'),
	}; return labels[property];
}
const libraryChanges = new WeakCachedFunction((current: CanvasLibrary) => new WeakCachedFunction((update: CanvasLibrary) => {
	const before = libraryEntries(current), after = libraryEntries(update);
	const changes = [];
	for (const id of new Set([...before.keys(), ...after.keys()])) {
		const old = before.get(id), next = after.get(id);
		if (!structuralEquals(old, next)) changes.push({ id, old, next });
	}
	return changes;
}));

function libraryEntries({ document, guidance }: CanvasLibrary): Map<string, { readonly name: string; readonly value: unknown; readonly description: string; readonly shape?: CanvasShape; }> {
	const result = new Map<string, { name: string; value: unknown; description: string; shape?: CanvasShape; }>();
	if (guidance) result.set('guidance', { name: localize('sessions.design.usageNotes', 'Usage notes'), value: guidance, description: guidance });
	const catalog = getCanvasResourceCatalog(document.resources);
	const variables = new Map(catalog.variables.map(item => [item.id, item.name]));
	const collections = new Map(catalog.collections.map(item => [item.id, item]));
	const styles = new Map(catalog.styles.map(item => [item.id, item.name]));
	const variableName = (id: string): string => variables.get(id) ?? localize('sessions.design.unavailableResource', 'Unavailable resource (last value retained)');
	for (const collection of catalog.collections) { result.set(collection.id, { name: collection.name, value: collection, description: localize('sessions.design.collectionReview', 'Modes: {0}\nDefault: {1}', collection.modes.map(mode => mode.name).join(', '), collection.modes.find(mode => mode.id === collection.defaultMode)!.name) }); }
	for (const variable of catalog.variables) {
		const collection = collections.get(variable.collectionId)!;
		const modes = collection.modes.map(mode => {
			const value = variable.values[mode.id];
			return mode.name + ': ' + (typeof value === 'object' ? variableName(value.alias) : value);
		});
		result.set(variable.id, { name: variable.name, value: variable, description: [typeLabels()[variable.type], ...modes, variable.usage].filter(Boolean).join('\n') });
	}
	for (const style of catalog.styles) {
		const values = Object.entries(style.values).map(([key, value]) => key === 'effects' && Array.isArray(value) ? localize('sessions.design.effectsReview', 'Effects: {0}', value.map(describeCanvasEffect).join('; ')) : key === 'effects' ? localize('sessions.design.shadowReview', 'Shadow: X {0}, Y {1}, blur {2}, color {3}', value.x, value.y, value.blur, value.color) : key === 'layoutGuide' ? localize('sessions.design.guideReview', 'Layout guide: {0} px, {1}', value.size, value.color) : `${canvasPropertyLabel(key as CanvasBindableProperty)}: ${value}`);
		const themed = style.modeEffects && document.resources
			? Object.entries(designShadowValues(document.resources, style)).map(([name, value]) => name + ': ' + value) : values;
		const bindings = Object.entries(style.bindings ?? {}).map(([key, id]) => `${canvasPropertyLabel(key as CanvasBindableProperty)}: ${variableName(id)}`);
		result.set(style.id, { name: style.name, value: style, description: [styleLabels()[style.kind], ...themed, ...bindings, style.usage].filter(Boolean).join('\n') });
	}
	const describe = (shape: CanvasShape, depth = 0): string => [
		'  '.repeat(depth) + localize('sessions.design.componentLayerReview', '{0}: {1} × {2}, fill {3}', shape.name || localize('sessions.design.layer', 'Layer'), shape.width, shape.height, shape.fill),
		...Object.keys(canvasPropertyTypes).filter(key => !['width', 'height', 'fill'].includes(key) && getCanvasProperty(shape, key as CanvasBindableProperty) !== undefined).map(key => `${canvasPropertyLabel(key as CanvasBindableProperty)}: ${getCanvasProperty(shape, key as CanvasBindableProperty)}`),
		...Object.entries(shape.bindings ?? {}).map(([key, id]) => `${canvasPropertyLabel(key as CanvasBindableProperty)}: ${variableName(id)}`),
		...Object.entries(shape.styleBindings ?? {}).map(([kind, id]) => `${styleLabels()[kind as CanvasStyleKind]}: ${styles.get(id) ?? localize('sessions.design.unavailableResource', 'Unavailable resource (last value retained)')}`),
		...(shape.kind === 'frame' && shape.component?.kind === 'main' && shape.component.variant ? Object.entries(shape.component.variant).map(([key, value]) => `${key}: ${value}`) : []),
		...(shape.kind === 'frame' || shape.kind === 'group' ? shape.children.map(child => describe(child, depth + 1)) : []),
	].join('\n');
	for (const shape of flattenCanvasShapes(document.shapes)) { if (shape.kind === 'frame' && shape.component) { result.set(shape.id, { name: shape.name || localize('sessions.design.component', 'Component'), value: shape, description: describe(shape), shape }); } }
	return result;
}

function componentLabel(shape: Extract<CanvasShape, { kind: 'frame'; }>): string {
	const name = shape.name || localize('sessions.design.component', 'Component');
	return shape.component?.kind === 'main' && shape.component.variant ? `${name} (${Object.entries(shape.component.variant).map(([key, value]) => `${key}=${value}`).join(', ')})` : name;
}

function overrideLabel(field: CanvasOverride, resources: CanvasResources | undefined): string {
	if (field.startsWith('bindings:')) { return localize('sessions.design.bindingOverride', 'Variable: {0}', canvasPropertyLabel(field.slice(9) as CanvasBindableProperty)); }
	if (field.startsWith('styleBindings:')) { return localize('sessions.design.styleOverride', 'Style: {0}', ({ fill: localize('sessions.design.fillStyle', 'Paint style'), text: localize('sessions.design.textStyle', 'Text style'), effect: localize('sessions.design.effectStyle', 'Effect style'), grid: localize('sessions.design.gridStyle', 'Layout guide style') })[field.slice(14) as 'fill']); }
	if (field.startsWith('variableModes:')) { return localize('sessions.design.modeOverride', 'Mode: {0}', getCanvasResourceCatalog(resources).collections.find(collection => collection.id === field.slice(14))?.name ?? localize('sessions.design.collection', 'Collection')); }
	const labels: Partial<Record<CanvasOverride, string>> = {
		visible: localize('sessions.design.visibility', 'Visibility'), opacity: localize('sessions.design.opacity', 'Opacity'), fontFamily: localize('sessions.design.fontFamily', 'Font family'), fontWeight: localize('sessions.design.fontWeight', 'Font weight'), lineHeight: localize('sessions.design.lineHeight', 'Line height'), letterSpacing: localize('sessions.design.letterSpacing', 'Letter spacing'), effects: localize('sessions.design.effectStyle', 'Effect style'), layoutGuide: localize('sessions.design.gridStyle', 'Layout guide style'), bindings: localize('sessions.design.variables', 'Variables'), styleBindings: localize('sessions.design.styles', 'Styles'), variableModes: localize('sessions.design.variableModes', 'Variable modes'),
		name: localize('sessions.design.layerName', 'Layer name'), width: localize('sessions.design.width', 'Width'), height: localize('sessions.design.height', 'Height'), fill: localize('sessions.design.fill', 'Fill'), text: localize('sessions.design.text', 'Text'), fontSize: localize('sessions.design.fontSize', 'Font size'), strokeWidth: localize('sessions.design.strokeWidth', 'Stroke width'), crop: localize('sessions.design.imageCrop', 'Image crop'), assetId: localize('sessions.design.image', 'Image'), assetVersionId: localize('sessions.design.imageVersion', 'Image version'), autoLayout: localize('sessions.design.autoLayout', 'Auto layout'), sizeLimits: localize('sessions.design.sizeLimits', 'Size limits'), motion: localize('sessions.design.animation', 'Animation'), interactions: localize('sessions.design.interactions.title', 'Interactions'), instance: localize('sessions.design.instance', 'Instance'),
	};
	return labels[field]!;
}
