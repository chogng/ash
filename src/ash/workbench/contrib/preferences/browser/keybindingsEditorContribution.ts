import { getWindow, h } from '../../../../base/browser/dom.js';
import type { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { parse, parseJsonDocument, type ParseError } from '../../../../base/common/json.js';
import { Keybinding, logicalKey, MAX_KEYBINDING_CHORDS } from '../../../../base/common/keybindings.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorAction2 } from '../../../../editor/browser/editorExtensions.js';
import { EditorContributionInstantiation, registerEditorContribution } from '../../../../editor/browser/editorFeatureRegistration.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { TextModel } from '../../../../editor/common/model/textModel.js';
import { SnippetController2 } from '../../../../editor/contrib/snippet/browser/snippetController2.js';
import { parseSnippet } from '../../../../editor/contrib/snippet/common/snippetParser.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { createWorkbenchDialogOptions } from '../../../browser/parts/dialogs/dialog.js';
import { ResourceFilenameContext, ResourceSchemeContext } from '../../../common/contextkeys.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { SmartSnippetInserter } from '../common/smartSnippetInserter.js';
import { DefineKeybindingWidget } from './keybindingWidgets.js';

const commandId = 'editor.action.defineKeybinding';
const inKeybindingsJson = ContextKeyExpr.and(
	ResourceSchemeContext.isEqualTo(Schemas.vscodeUserData),
	ResourceFilenameContext.isEqualTo('keybindings.json'),
	EditorContextKeys.writable,
);

class DefineKeybindingEditorContribution extends Disposable {
	public static readonly ID = 'editor.contrib.defineKeybinding';
	private readonly recording = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		private readonly editor: ICodeEditor,
		@IUserDataProfileService private readonly profiles: IUserDataProfileService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ILayoutService private readonly layout: ILayoutService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
	}

	public async showDefineKeybindingWidget(): Promise<void> {
		const model = this.editor.getModel();
		const cursor = this.editor.getPosition();
		const editorNode = this.editor.getDomNode();
		if (this.recording.value || !(model instanceof TextModel) || !cursor || !editorNode || this.editor.isSimpleWidget || this.editor.getOption(EditorOption.readOnly)
			|| model.uri.toString() !== this.profiles.currentProfile.keybindingsResource.toString()) {
			return;
		}
		const source = model.getValue();
		const jsonOptions = { allowComments: true, allowTrailingComma: true };
		const errors: ParseError[] = [];
		const current = parse(source, errors, { allowTrailingComma: true, allowEmptyContent: true });
		if (errors.length || (current !== undefined && !Array.isArray(current))) {
			this.notifications.warn(localize('keybindings.recordingInvalidJson', 'Fix the JSON errors in keybindings.json before inserting a shortcut.'));
			return;
		}
		const recording = new DisposableStore();
		this.recording.value = recording;
		let widget: DefineKeybindingWidget | undefined;
		let insertButton: Button | undefined;
		try {
			// Cancel if the text changes while the dialog owns focus. The insertion position belongs to this revision.
			const changes = recording.add(new DisposableStore());
			changes.add(this.editor.onDidChangeModel(() => recording.dispose()));
			changes.add(model.onDidChangeContent(() => recording.dispose()));
			changes.add(model.onWillDispose(() => recording.dispose()));
			const container = this.layout.getContainer(getWindow(editorNode));
			const dialog = recording.add(new Dialog(container, localize('keybindings.record', 'Record keybinding'), [
				localize('keybindings.recordingInsert', 'Insert'), localize('dialog.cancel', 'Cancel'),
			], createWorkbenchDialogOptions({
				cancelId: 1,
				buttonOptions: [{ styleButton: button => { insertButton = button; button.enabled = false; } }],
				renderBody: body => {
					const help = h(body.ownerDocument, 'p');
					help.id = 'ash-keybindings-json-recording-help';
					help.textContent = localize('keybindings.recordingJsonHelp', 'Record up to {0} chords. Enter inserts the shortcut. Escape clears the recording, then closes the dialog when empty.', MAX_KEYBINDING_CHORDS);
					body.append(help);
					const input = widget = recording.add(this.instantiation.createInstance(DefineKeybindingWidget, body, {}));
					input.setAriaDescribedBy(help.id);
					recording.add(input.onDidChange(message => {
						if (insertButton) {
							insertButton.enabled = !!input.value;
						}
						this.accessibility.status(message);
					}));
				},
			}, this.instantiation.getOptional(IHostService))));
			const { button } = await dialog.show();
			const keybinding = widget?.value;
			if (recording.isDisposed || this.editor.getModel() !== model || this.editor.getOption(EditorOption.readOnly) || button !== 0 || !keybinding) {
				return;
			}
			changes.dispose();
			const insertion = SmartSnippetInserter.insertSnippet(model, cursor);
			const { insertSpaces, tabSize } = model.getOptions();
			const indent = insertSpaces ? ' '.repeat(tabSize) : '\t';
			const eol = model.getEOL();
			const line = model.getLineContent(insertion.position.lineNumber);
			const before = line.slice(0, insertion.position.column - 1);
			const after = line.slice(insertion.position.column - 1);
			const atIndent = !insertion.prepend && /^[\t ]*$/u.test(before);
			const entryIndent = (atIndent && before) || indent;
			const start = atIndent ? entryIndent.slice(before.length) : insertion.prepend.replace('\n', eol) + eol + entryIndent;
			const end = insertion.append === ']' ? eol + ']' : insertion.append;
			// Preserve the indentation already present before an existing item or comment.
			const separator = after.trim() && !after.trimStart().startsWith(',') ? eol + (atIndent ? before : '') : '';
			const keyLiteral = JSON.stringify(keybinding).replace(/[\\$]/gu, '\\$&');
			const snippet = parseSnippet([
				`${start}{`,
				`${entryIndent}${indent}"key": ${keyLiteral},`,
				`${entryIndent}${indent}"command": "\${1:commandId}",`,
				`${entryIndent}${indent}"when": "\${2:editorTextFocus}"`,
				`${entryIndent}}${end}$0${separator}`,
			].join(eol));
			const offset = model.offsetAt(insertion.position);
			const candidate = source.slice(0, offset) + snippet.text + source.slice(offset);
			if (parseJsonDocument(candidate, jsonOptions).errors.length) {
				this.notifications.warn(localize('keybindings.recordingInvalidJson', 'Fix the JSON errors in keybindings.json before inserting a shortcut.'));
				return;
			}
			this.editor.pushUndoStop();
			if (this.editor.executeEdits(commandId, [{ range: Range.fromPositions(insertion.position), text: snippet.text }])) {
				this.editor.pushUndoStop();
				SnippetController2.get(this.editor)?.startSession(model, [offset], snippet);
				this.editor.focus();
			}
		} finally {
			if (this.recording.value === recording) {
				this.recording.clear();
			}
		}
	}
}

registerEditorContribution(DefineKeybindingEditorContribution.ID, DefineKeybindingEditorContribution, EditorContributionInstantiation.Lazy);
registerAction2(class DefineKeybindingAction extends EditorAction2 {
	constructor() {
		const key = logicalKey('k', { primaryKey: true });
		super({
			id: commandId,
			title: localize2('keybindings.record', 'Record keybinding'),
			precondition: inKeybindingsJson,
			f1: true,
			keybinding: {
				primary: Keybinding.chord(key, key),
				when: ContextKeyExpr.and(inKeybindingsJson, EditorContextKeys.editorTextFocus.isEqualTo(true)),
				weight: KeybindingWeight.WorkbenchContrib,
			},
			menu: { id: MenuId.EditorContext, group: '1_modification', when: inKeybindingsJson },
		});
	}

	public override runEditorCommand(_accessor: ServicesAccessor, editor: ICodeEditor): Promise<void> | undefined {
		return editor.getContribution<DefineKeybindingEditorContribution>(DefineKeybindingEditorContribution.ID)?.showDefineKeybindingWidget();
	}
});
