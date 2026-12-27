// Only the two base directories define product icon IDs. Optical drawings
// replace artwork at a specific size within the Agent Window font.
export const opticalArtwork = ([16, 32, 40] as const).map(size => ({
	directory: `agent-window/optical/${size}`, size,
}));

export const artworkDirectories = ['ide', 'agent-window', ...opticalArtwork.map(({ directory }) => directory)];
