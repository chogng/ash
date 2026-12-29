import type { CodeEditorWidgetOptions } from '../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';

/** Text inputs keep text editing commands without activating document editor commands.
 * Each host chooses its own contributions, sizing, and completion behavior.
 */
export function getSimpleEditorOptions() {
	return {
		isSimpleWidget: true,
		presentation: 'embedded',
		lineDecorationsWidth: 0,
		glyphMargin: false,
		folding: false,
		overviewRulerLanes: 0,
		scrollBeyondLastLine: false,
		tabFocusMode: true,
	} satisfies Partial<CodeEditorWidgetOptions>;
}
