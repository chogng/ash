import { type IResourceEditorInput, editorFactoryRegistry, requireRecord, requireString, type IEditorSerializer, type IEditorFactoryRegistry } from '../../../common/editor.js';
import type { ISerializedEditorInput } from '../../../common/editor/editorGroupModel.js';
import { CustomEditorInput } from './customEditorInput.js';

export class CustomEditorInputSerializer implements IEditorSerializer {
	public readonly typeId = CustomEditorInput.ID;
	public canSerialize(input: IResourceEditorInput): boolean { return input instanceof CustomEditorInput; }
	public serialize(input: IResourceEditorInput, registry: IEditorFactoryRegistry): unknown {
		if (!(input instanceof CustomEditorInput)) {
			throw new TypeError('Expected a custom editor input');
		}
		return { editorId: input.editorId, source: registry.serialize(input.toUntyped()) };
	}
	public deserialize(value: unknown, registry: IEditorFactoryRegistry): CustomEditorInput {
		const input = requireRecord(value, 'custom editor input');
		return new CustomEditorInput(registry.deserialize(input.source as ISerializedEditorInput), requireString(input.editorId, 'custom editor ID'));
	}
}

editorFactoryRegistry.registerStaticEditorSerializer(new CustomEditorInputSerializer());
