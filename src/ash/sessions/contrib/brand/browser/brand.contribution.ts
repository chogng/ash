import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';

const HasSelectedBrandFrame = new RawContextKey<boolean>('sessions.artifacts.brand.hasSelectedFrame', false);

class BrandWorkspace extends CanvasWorkspace {
	public static registerToolbarActions(): void {
		const when = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Brand);
		const menu = { id: Menus.ArtifactFloatingToolbar, group: 'navigation', when };
		const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
		for (const [order, [id, title, width, height]] of ([
			['square', localize2('sessions.artifacts.brand.square', 'Square asset'), 1080, 1080],
			['portrait', localize2('sessions.artifacts.brand.portrait', 'Portrait asset'), 1080, 1920],
			['landscape', localize2('sessions.artifacts.brand.landscape', 'Landscape asset'), 1200, 628],
		] as const).entries()) {
			registerAction2(class extends Action2 {
				constructor() {
					super({
						id: 'sessions.artifacts.brand.' + id, title, precondition: editable, menu: { ...menu, order },
					});
				}
				override run(_accessor: ServicesAccessor, workspace: unknown) {
					if (workspace instanceof BrandWorkspace && workspace.canRun(this.desc.precondition)) return workspace.addFrame(width, height);
				}
			});
		}
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: 'sessions.artifacts.brand.variants', title: localize2('sessions.artifacts.brand.variants', 'Create size variants'),
					precondition: ContextKeyExpr.and(editable, HasSelectedBrandFrame.isEqualTo(true)), menu: { ...menu, order: 3 },
				});
			}
			override run(_accessor: ServicesAccessor, workspace: unknown) {
				if (workspace instanceof BrandWorkspace && workspace.canRun(this.desc.precondition)) return workspace.createVariants();
			}
		});
	}

	private get selectedFrame(): CanvasShape | undefined {
		return this.document.model.value.shapes.find(shape => shape.kind === 'frame' && this.editor.selection.ids.has(shape.id));
	}

	private createVariants(): void {
		const frame = this.selectedFrame;
		if (frame?.kind !== 'frame') { return; }
		const clone = (shape: CanvasShape): CanvasShape => {
			const copy = { ...shape, id: generateUuid() };
			return copy.kind === 'frame' || copy.kind === 'group' ? { ...copy, children: copy.children.map(clone) } : copy;
		};
		const right = Math.max(...this.document.model.value.shapes.map(shape => shape.x + shape.width));
		const variants = [[1080, 1080], [1080, 1920], [1200, 628]].map(([width, height], index): CanvasShape => ({
			...frame, id: generateUuid(), x: right + 40 + index * 1240, y: frame.y, width, height,
			children: frame.children.length === 0 ? [] : [{ id: generateUuid(), kind: 'group', x: 0, y: 0, width: Math.min(width / frame.width, height / frame.height) * frame.width, height: Math.min(width / frame.width, height / frame.height) * frame.height, rotation: 0, fill: frame.fill, contentWidth: frame.width, contentHeight: frame.height, children: frame.children.map(clone) }],
		}));
		this.document.model.applyEdit([...this.document.model.value.shapes, ...variants]);
		this.editor.revealShape(variants[0].id);
	}
	protected override bindToolbarContext(contextKeys: IContextKeyService): () => void {
		const hasSelectedFrame = HasSelectedBrandFrame.bindTo(contextKeys);
		return () => hasSelectedFrame.set(this.selectedFrame !== undefined);
	}
}

BrandWorkspace.registerToolbarActions();
registerCanvasDocumentOptions(ArtifactWorkspaceId.Brand, { share: 'pages' });
registerCanvasProperties({
	kind: ArtifactWorkspaceId.Brand,
	title: 'Brand properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.brand.properties' },
	preset: 'layout',
});

registerCanvasWorkspace({
	id: ArtifactWorkspaceId.Brand,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Brand),
	description: localize('sessions.artifacts.brand.description', 'Create campaign artwork and generate size variants.'),
	icon: Lxicon.symbolColor,
	help: localize('sessions.artifacts.brand.help', 'Choose Square asset, Portrait asset or Landscape asset to start a marketing layout. Select a frame and choose Create size variants to create three editable copies with proportional content. Undo removes the whole batch. Import images through the canvas tools.'),
}, BrandWorkspace);
