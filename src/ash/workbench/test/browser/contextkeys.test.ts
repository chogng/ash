import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../base/common/uri.js';
import { ContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { StaticResourceContextKey } from '../../common/contextkeys.js';

test('StaticResourceContextKey publishes one complete projection and clears stale language and resource keys', () => {
	using context = new ContextKeyService();
	const keys = new StaticResourceContextKey(context);
	const snapshot = () => ['resource', 'resourceSet', 'resourceScheme', 'resourcePath', 'resourceDirname', 'resourceFilename', 'resourceExtname', 'resourceLangId']
		.map(key => context.getValue(key));
	const changes: unknown[] = [];
	using listener = context.onDidChangeContext(() => changes.push(snapshot()));
	const file = URI.file('C:\\src\\main.ts');
	keys.set(file, 'typescript');
	const remote = URI.parse('vscode-remote://ssh-remote+host/work/.env?ref=head');
	keys.set(remote);
	keys.set(undefined);
	keys.reset();
	assert.deepEqual(changes, [
		[file.toString(), true, 'file', file.fsPath, file.fsPath.slice(0, -'\\main.ts'.length), 'main.ts', '.ts', 'typescript'],
		[remote.toString(), true, remote.scheme, '/work/.env', '/work', '.env', '', undefined],
		[undefined, false, undefined, undefined, undefined, undefined, undefined, undefined],
		Array(8).fill(undefined),
	]);
});
