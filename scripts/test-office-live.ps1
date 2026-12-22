# Run in a fresh Windows PowerShell STA from the Ash repository root.
param(
    [Parameter(Mandatory)][ValidateSet('Excel','PowerPoint')][string]$Application,
    [Parameter(Mandatory)][string]$Server,
    [Parameter(Mandatory)][string]$Node,
    [Parameter(Mandatory)][string]$McpHost
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop') { throw 'Use Windows PowerShell for Office COM' }
$env:ASH_TEST_NODE = (Resolve-Path -LiteralPath $Node).Path
$env:ASH_TEST_MCP_HOST = (Resolve-Path -LiteralPath $McpHost).Path
$serverPath = (Resolve-Path -LiteralPath $Server).Path
$env:ASH_TEST_EXCEL_PID = $null
$env:ASH_TEST_MARKER = 'ash-' + $Application.ToLowerInvariant() + '-test-' + [guid]::NewGuid().ToString('N')
function Invoke-OfficeRoundTrip {
    $test = $Application.ToLowerInvariant() + '_live_round_trip'
    just test ash-mcp-extension --lib $test -- --ignored --nocapture
    if ($LASTEXITCODE -ne 0) { throw "$Application Live test failed" }
}
function Test-EmbeddedPicture($Presentation) {
    $pictures = @($Presentation.Slides.Item(1).Shapes | Where-Object { $_.Type -eq 13 })
    if ($pictures.Count -ne 1) { throw 'Expected one embedded picture' }
    $image = $pictures[0]
    foreach ($pair in @(@('Left',360), @('Top',220), @('Width',120), @('Height',60))) {
        $property = $pair[0]
        if ([Math]::Abs($image.$property - $pair[1]) -gt 0.01) { throw "Wrong image $property" }
    }
    # Save a disposable copy after the host has released its source PNG.
    # Compare the actual embedded bytes to the known 2x1 test fixture.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $dir = [IO.Directory]::CreateDirectory([IO.Path]::Combine([IO.Path]::GetTempPath(), $env:ASH_TEST_MARKER))
    $copy = [IO.Path]::Combine($dir.FullName, 'verify.pptx')
    try {
        $Presentation.SaveCopyAs($copy, 24)
        $archive = [IO.Compression.ZipFile]::OpenRead($copy)
        try {
            $media = @($archive.Entries | Where-Object { $_.FullName -like 'ppt/media/*.png' })
            if ($media.Count -ne 1) { throw 'Missing or duplicate PNG in saved copy' }
            $stream = $media[0].Open()
            try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
            if ($hash -ne '98b0e17085cab4bbb2a68b6f6e051603f37f96b89c46a3fcdbaaf6f3bea5c063') {
                throw 'Saved PNG does not match the source'
            }
        } finally { $archive.Dispose() }
    } finally {
        [IO.File]::Delete($copy)
        $dir.Delete()
    }
    Write-Output 'Verified centered embedded picture through COM and identical PNG bytes in saved PPTX'
}
if ($Application -eq 'Excel') {
    $env:ASH_TEST_EXCEL = $serverPath
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ExcelFixture {
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
'@
    $existing = @(Get-Process EXCEL -ErrorAction SilentlyContinue | ForEach-Object Id)
    $excel = New-Object -ComObject Excel.Application
    [uint32]$instance = 0
    [void][ExcelFixture]::GetWindowThreadProcessId($excel.Hwnd, [ref]$instance)
    if (!$instance -or $existing -contains $instance -or $excel.Workbooks.Count) { throw 'No isolated Excel instance' }
    $workbook = $null
    $other = $null
    try {
        if ($existing.Count) { $env:ASH_TEST_EXCEL_PID = [string]$instance }
        $workbook = $excel.Workbooks.Add()
        $sheet = $workbook.Worksheets.Item(1)
        $sheet.Name = 'AshFixture'
        $sheet.Range('A1').Value2 = $env:ASH_TEST_MARKER
        $env:ASH_TEST_DOCUMENT = [string]$workbook.Name
        $other = $excel.Workbooks.Add()
        $other.Worksheets.Item(1).Name = 'AshFixture'
        $other.Worksheets.Item(1).Range('A1').Value2 = 'untouched'
        Invoke-OfficeRoundTrip
        if ($other.Worksheets.Item(1).Range('A1').Value2 -cne 'untouched') { throw 'Wrong workbook' }
        if ($sheet.Range('A1').Value2 -cne ([string][char]0x6d4b + [char]0x8bd5 + ' ' + [char]::ConvertFromUtf32(0x1f350)) -or
            $sheet.Range('B2').Formula -cne '=SUM(B1:C1)' -or $sheet.Range('B2').Value2 -ne 42 -or
            !$sheet.Range('A1').Font.Bold -or $null -ne $sheet.Range('D1').Value2) { throw 'Unexpected Excel values or style' }
        Write-Output 'Verified Excel text, values, formula result 42, bold and range boundary through COM'
    } finally {
        if ($other) { $other.Close($false) }
        if ($workbook) { $workbook.Close($false) }
        if (!$excel.Workbooks.Count) { $excel.Quit() }
    }
} else {
    if (Get-Process POWERPNT -ErrorAction SilentlyContinue) { throw 'PowerPoint already running' }
    $env:ASH_TEST_POWERPOINT = $serverPath
    $ppt = New-Object -ComObject PowerPoint.Application
    $deck = $null
    $other = $null
    try {
        if ($ppt.Presentations.Count) { throw 'Existing presentation' }
        $deck = $ppt.Presentations.Add(-1)
        $slide = $deck.Slides.Add(1,12)
        $box = $slide.Shapes.AddTextbox(1,48,48,600,80)
        $box.TextFrame.TextRange.Text = $env:ASH_TEST_MARKER
        $env:ASH_TEST_DOCUMENT = [string]$deck.Name
        $other = $ppt.Presentations.Add(-1)
        $another = $other.Slides.Add(1,12).Shapes.AddTextbox(1,48,48,600,80)
        $another.TextFrame.TextRange.Text = 'untouched'
        Invoke-OfficeRoundTrip
        if ($other.Slides.Count -ne 1 -or $other.Slides.Item(1).Shapes.Count -ne 1 -or
            $another.TextFrame.TextRange.Text -cne 'untouched') { throw 'Wrong presentation' }
        if ($box.TextFrame.TextRange.Text -cne ([string][char]0x5df2 + [char]0x9a8c + [char]0x8bc1 + ' ' + [char]::ConvertFromUtf32(0x1f350)) -or
            $box.TextFrame.TextRange.Font.Bold -ne -1 -or $deck.Slides.Count -ne 4 -or
            $deck.Slides.Item(2).Shapes.Item(2).TextFrame.TextRange.Text -cne 'Live content') {throw 'Unexpected PowerPoint edit'}
        Test-EmbeddedPicture $deck
        Write-Output 'Verified PowerPoint replacement, bold and new slide content through COM'
    } finally {
        if ($other) { $other.Saved = -1; $other.Close() }
        if ($deck) { $deck.Saved = -1; $deck.Close() }
        if (!$ppt.Presentations.Count) { $ppt.Quit() }
    }
}
