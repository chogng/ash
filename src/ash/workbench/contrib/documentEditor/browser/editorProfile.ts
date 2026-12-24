import type { EditorProfile } from '../../../services/documentEditor/browser/documentEditorProfile.js';
import { DocumentEditorPane } from './documentEditorPane.js';
import type { EditorPaneCreationOptions } from '../../../browser/parts/editor/editorPane.js';
import type { EditorPaneOptions } from './documentEditorPane.js';

export interface EditorRuntimeOptions {
	readonly providerSignal?: AbortSignal;
	readonly modelCompatibility?: string;
	readonly onSave?: () => Promise<void | boolean>;
}

/** Materializes one profile into pane options while keeping Workbench services at the composition root. */
export function createDocumentEditorPaneOptions(profile: EditorProfile, runtime: EditorRuntimeOptions = {}): EditorPaneOptions {
	return {
		...profile.create(), ...runtime, editorId: profile.editorId, contentType: profile.contentType,
	};
}

/** Product presentations and installed clients share the same document services. */
export function resolveDocumentPaneOptions(profile: EditorProfile, options: EditorPaneCreationOptions, providerSignal?: AbortSignal, modelCompatibility?: string): EditorPaneOptions {
	const instantiationService = options.instantiationService;
	if (!instantiationService) throw new Error('Document editor requires the Workbench instantiation service');
	return createDocumentEditorPaneOptions(profile, {
		onSave: options.onSave,
		providerSignal,
		modelCompatibility,
	});
}

export function createDocumentEditorPane(profile: EditorProfile, options: EditorPaneCreationOptions, providerSignal?: AbortSignal, modelCompatibility?: string): DocumentEditorPane {
	const paneOptions = resolveDocumentPaneOptions(profile, options, providerSignal, modelCompatibility);
	return options.instantiationService!.createInstance(DocumentEditorPane, paneOptions);
}
