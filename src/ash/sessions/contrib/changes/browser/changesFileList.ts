import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { type IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import type { MultiDiffEditorInputItem } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import type { MultiDiffFileListPosition } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorWithFileListWidget.js';

export const ChangesFileListPosition = new RawContextKey<MultiDiffFileListPosition>('sessions.changes.fileListPosition', 'automatic');
export const ChangesSeparateFiles = new RawContextKey<boolean>('sessions.changes.separateFiles', false);
export const ChangesGroupByFolder = new RawContextKey<boolean>('sessions.changes.groupByFolder', false);
export const ChangesShowFileList = new RawContextKey<boolean>('sessions.changes.showFileList', false);

export function getFileListPosition(storage: IStorageService): MultiDiffFileListPosition {
	const position = storage.get(ChangesFileListPosition.key, StorageScope.PROFILE);
	return position === 'left' || position === 'right' || position === 'top' ? position : 'automatic';
}

export function getChangePath(item: MultiDiffEditorInputItem): string {
	return item.fileList?.path ?? item.modified.preferredResource?.path ?? item.goToFile?.resource.path ?? item.label;
}

export function getChangeCategory(item: MultiDiffEditorInputItem): { id: string; label: string; } | undefined {
	const path = getChangePath(item).replaceAll('\\', '/');
	if (/(^|\/)(generated|__generated__|dist|out|coverage|node_modules)\/|\.(generated|gen|min)\.|\.map$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/i.test(path)) {
		return { id: 'generated', label: localize('sessions.changes.generatedFiles', 'Generated') };
	}
	if (/(^|\/)(__tests__|tests?|specs?|e2e|__snapshots__)\/|[._-](test|spec|tests)\.|(^|\/)test_|\.snap$/i.test(path)) {
		return { id: 'tests', label: localize('sessions.changes.testFiles', 'Tests') };
	}
	if (/(^|\/)(build|scripts|tools|cmake|\.github\/workflows)\/|(^|\/)(Makefile|Dockerfile|CMakeLists\.txt|build\.gradle|package\.json|Cargo\.toml|tsconfig[^/]*\.json|(?:vite|webpack|rollup|esbuild)\.config\.[^/]+)$/i.test(path)) {
		return { id: 'build', label: localize('sessions.changes.buildFiles', 'Build') };
	}
	return undefined;
}
