import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from 'vite';
import { chatGPTWebAdapterPath, hasChatGPTWebAdapter } from '../chatAdapters.ts';

export async function chatGPTVerificationPlugin(root: string): Promise<Plugin | false> {
	if (!await hasChatGPTWebAdapter(root)) return false;
	// The optional browser entry is a build input. Keep it out of the Node and Electron host graphs.
	const entry = pathToFileURL(resolve(root, chatGPTWebAdapterPath, 'browser/chatGPTVerification.ts'));
	const { installChatGPTVerification } = await import(entry.href);
	if (typeof installChatGPTVerification !== 'function') throw new Error('Invalid ChatGPT verification entry');
	const path = 'browser/chatgpt/verification.js';
	const verificationScript = `(${installChatGPTVerification.toString()})();`;
	return {
		name: 'ash-chatgpt-verification',
		generateBundle() {
			this.emitFile({ type: 'asset', fileName: path, source: verificationScript });
		},
		configureServer(server) {
			server.middlewares.use(`/${path}`, (request, response, next) => {
				if (request.method !== 'GET') { next(); return; }
				response.setHeader('Content-Type', 'text/javascript');
				response.setHeader('Cache-Control', 'no-store');
				response.end(verificationScript);
			});
		},
	};
}
