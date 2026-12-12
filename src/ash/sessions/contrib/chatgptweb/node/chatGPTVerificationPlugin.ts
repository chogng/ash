import type { Plugin } from 'vite';
import { installChatGPTVerification } from '../browser/chatGPTVerification.ts';

export function chatGPTVerificationPlugin(): Plugin {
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
