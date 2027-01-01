import assert from 'node:assert/strict';
import { test } from 'mocha';
import { decodeAppServerServerRequestResult } from '../../../../../../../.build/protocol/typescript/AppServerProtocolDecoder.js';
import type { AppHostRequestParams, AppHostResult } from '../../../../../../../.build/protocol/typescript/index.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { AppServerProtocolClient, AppServerRequestContext } from '../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { AppServerAppToolsHost } from '../../browser/appServerAppToolsHost.js';
import type { IAppToolsHost } from '../../browser/appTools.js';

test('app/request validates canvas file revisions without adding undefined fields to other results', async () => {
	let respond!: (params: AppHostRequestParams, context: AppServerRequestContext) => Promise<AppHostResult>;
	const client = {
		onStateChange: () => Disposable.None,
		registerRequestHandler(_: unknown, handler: typeof respond) {
			respond = handler;
			return Disposable.None;
		},
	} as unknown as AppServerProtocolClient;
	using host = new AppServerAppToolsHost(client, {
		[Symbol.dispose]() { },
		artifacts: {
			async execute({ artifact }, _operation, _signal, record) {
				if (artifact.kind === 'design') record?.('disk');
				return { kind: artifact.kind, format: 'json', revision: 'content' };
			},
		},
	} as IAppToolsHost);
	for (const kind of ['design', 'sheet'] as const) {
		const response = await respond({
			sessionId: 'session', threadId: 'thread', turnId: 'turn',
			artifact: { type: 'bound', kind, bindingId: 'binding', origin: 'chat' },
			operation: { type: 'readBoundArtifact' },
		}, { signal: new AbortController().signal });
		const result = decodeAppServerServerRequestResult('app/request', response);
		const json = JSON.stringify({ kind, format: 'json', revision: 'content' });
		assert.deepEqual(result, kind === 'design' ? { json, artifactFileRevision: 'disk' } : { json });
	}
});
