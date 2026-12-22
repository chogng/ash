# Run in Windows PowerShell (STA) from the repository root with desktop Word closed.
param(
    [Parameter(Mandatory)][string]$Node,
    [Parameter(Mandatory)][string]$WordServer
)
$ErrorActionPreference = 'Stop'
if (Get-Process -Name WINWORD -ErrorAction SilentlyContinue) { throw 'Word already running' }
if ($PSVersionTable.PSEdition -ne 'Desktop') { throw 'Use Windows PowerShell for Word COM' }
$env:ASH_TEST_NODE = (Resolve-Path -LiteralPath $Node).Path
$env:ASH_TEST_WORD = (Resolve-Path -LiteralPath $WordServer).Path
$word = $null
$doc = $null
try {
    $word = New-Object -ComObject Word.Application
    if ($word.Documents.Count) { throw 'Existing Word documents' }
    $word.Visible = $false
    $doc = $word.Documents.Add()
    $env:ASH_TEST_MARKER = 'ash-word-test-' + [guid]::NewGuid().ToString('N')
    $env:ASH_TEST_DOCUMENT = [string]$doc.Name
    $doc.Content.Text = $env:ASH_TEST_MARKER
    if (![object]::ReferenceEquals($word.ActiveDocument, $doc)) { throw 'Unexpected document' }

    just test ash-mcp-extension --lib word_live_round_trip -- --ignored --nocapture
    if ($LASTEXITCODE -ne 0) { throw 'Word Live test failed' }
    if ($doc.InlineShapes.Count -ne 1 -or $doc.Paragraphs.First.Range.Text.TrimEnd([char]13) -cne 'Ash Word Live verified') {
        throw 'Word document did not change'
    }
    Write-Output 'Verified live edits through Word COM'
} finally {
    if ($doc) { $doc.Close(0) }
    if ($word -and $word.Documents.Count -eq 0) {
        $noSave = 0
        $word.Quit([ref]$noSave)
    }
}
