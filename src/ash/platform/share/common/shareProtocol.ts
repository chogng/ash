export const shareId = /^[1-9]\d{12}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
export const shareProtocolHeader = 'X-Ash-Share-Protocol';
export const shareModeHeader = 'X-Ash-Share-Mode';
export const shareReaderHeader = 'X-Ash-Share-Reader';
export const shareToken = /^[a-f0-9]{64}$/u;

export const shareMaxBytes = 4 * 1024 * 1024;
export const shareMaxPages = 64;
export const shareDefaultDays = 7;
export const shareCreationWindow = 15 * 60_000;
export const shareVersion = /^[a-f0-9]{64}$/u;
export const sharePagePath = /^(?:[a-z0-9][a-z0-9-]{0,63}\/)?index\.html$/u;

export interface IShareFile {
	readonly path: string;
	readonly contentType: 'text/html';
	readonly content: string;
}
