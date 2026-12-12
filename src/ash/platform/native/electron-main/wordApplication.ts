import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { validateWordResult, type WordRequest, type WordResult } from '../common/wordApplication.js';

// Keep the confirmed Document in one STA. The active window only gates undoable
// writes. It never selects a new target, even if the user switches documents.
const program = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Reply($result) {
    [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress))
}
function Body {
    $range = $doc.Content
    if ($range.End -gt 524289) { return $null }
    $text = [string]$range.Text
    if ($text.EndsWith([string][char]13)) { $text = $text.Substring(0, $text.Length - 1) }
    return $text.Replace([char]13, [char]10)
}
function Edit($request, $text) {
    if (![string]::Equals($text, $request.expected, [StringComparison]::Ordinal)) { return 'conflict' }
    if (![object]::ReferenceEquals($word.ActiveDocument, $doc)) { return 'inactive' }
    if ($doc.ReadOnly -or $doc.ProtectionType -ne -1 -or $doc.TrackRevisions -or $doc.Revisions.Count) { return 'protected' }
    $changes = @($request.changes)
    $ranges = @()
    foreach ($change in $changes) {
        $range = $doc.Range([int]$change.start, [int]$change.end)
        $old = $text.Substring($change.start, ($change.end - $change.start))
        if (($change.start -eq $change.end -and $range.End -ne ($doc.Content.End - 1)) -or
            ![string]::Equals([string]$range.Text, $old, [StringComparison]::Ordinal) -or
            $range.Fields.Count -or $range.InlineShapes.Count -or $range.ContentControls.Count -or
            $range.Information(44) -or $range.Information(45)) { return 'protected' }
        $ranges += $range
    }
    if (![string]::Equals((Body), $text, [StringComparison]::Ordinal)) { return 'conflict' }
    if (![object]::ReferenceEquals($word.ActiveDocument, $doc)) { return 'inactive' }
    $undo = $word.UndoRecord
    if ($undo.IsRecordingCustomRecord) { return 'busy' }
    $undo.StartCustomRecord('Ash')
    try {
        for ($i = $changes.Count - 1; $i -ge 0; $i--) {
            $change = $changes[$i]
            $next = ([string]$change.text).Replace([char]10, [char]13)
            if ($change.start -eq $change.end -and $text.Length) { $next = [char]13 + $next }
            $ranges[$i].Text = $next
        }
    } finally { $undo.EndCustomRecord() }
    return 'applied'
}
try {
    $word = [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')
    $doc = $word.ActiveDocument
    if (!$doc -or !$doc.Windows.Count) { throw 'unavailable' }
    Reply @{kind='document'; name=[string]$doc.Name}
    while ($null -ne ($line = [Console]::ReadLine())) {
        $request = ConvertFrom-Json -InputObject $line
        if (!$doc.Windows.Count) { break }
        $text = Body
        if ($null -eq $text) { Reply @{kind='tooLarge'} }
        elseif ($request.action -eq 'read') { Reply @{kind='text'; content=$text} }
        elseif ($request.action -eq 'edit') {
            try { Reply @{kind=(Edit $request $text)} } catch { Reply @{kind='failed'} }
        }
    }
} catch { Reply @{kind='unavailable'} }
`;

/** One window can hold one confirmed Word document. Requests contain data only. */
export class WordApplication {
	private worker?: ChildProcessWithoutNullStreams;
	private id?: string;
	private pending?: (response: WordResult) => void;

	public disconnect(): void {
		const worker = this.worker;
		this.worker = undefined;
		this.id = undefined;
		this.pending?.({ kind: 'unavailable' });
		if (worker) { worker.kill(); }
	}

	public async request(request: WordRequest): Promise<WordResult> {
		if (request.action !== 'connect' && (!this.worker || request.id !== this.id)) { return { kind: 'unavailable' }; }
		if (request.action === 'disconnect') {
			this.disconnect();
			return { kind: 'disconnected' };
		}
		if (this.pending) { return { kind: 'busy' }; }
		if (request.action === 'connect') {
			this.disconnect();
			const root = process.env.SystemRoot;
			if (process.platform !== 'win32' || !root) { return { kind: 'unavailable' }; }
			const worker = this.worker = spawn(join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
				['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', program], { windowsHide: true });
			this.id = randomUUID();
			const stop = () => { if (this.worker === worker) { this.disconnect(); } };
			worker.on('error', stop);
			worker.on('exit', stop);
			worker.stdin.on('error', stop);
			worker.stderr.resume();
			const lines = createInterface({ input: worker.stdout, crlfDelay: Infinity });
			lines.on('line', line => {
				if (this.worker !== worker) { return; }
				try {
					const reply: unknown = JSON.parse(line);
					const result = validateWordResult({ ...reply as object, id: this.id });
					if (result.kind === 'unavailable') { stop(); }
					else { this.pending?.(result); }
				} catch { stop(); }
			});
		}
		return new Promise(resolve => {
			const timer = setTimeout(() => this.disconnect(), 15000);
			this.pending = result => {
				clearTimeout(timer);
				this.pending = undefined;
				resolve(result);
			};
			if (request.action !== 'connect') { this.worker!.stdin.write(JSON.stringify(request) + '\n'); }
		});
	}
}
