$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())) | ConvertFrom-Json
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.DisplayAlerts = $false
    $excel.EnableEvents = $false
    $book = $excel.Workbooks.Add()
    $sheet = $book.Worksheets.Item(1)
    $sheet.Columns.Item(9).ColumnWidth = 80
    $excel.Calculation = -4135
    $row = 0
    foreach ($line in $data.inputs) {
        $row++
        $col = 0
        foreach ($item in $line) {
            $col++
            if ($item -ne '') { $sheet.Cells.Item($row,$col).Value2 = $item }
        }
    }
    $cells = @()
    foreach ($expr in $data.formulas) {
        $cell = $sheet.Cells.Item(1 + 6 * $cells.Count,9)
        try {
            $cell.Formula2 = "=$expr"
            $cells += $cell
        } catch { $cells += $null }
    }
    $excel.CalculateFull()
    $spills = @{}
    $index = -1
    $values = foreach ($cell in $cells) {
        $index++
        if ($null -eq $cell) { '@rejected'; continue }
        if ($cell.HasSpill) {
            $area = $cell.SpillingToRange
            if ($area.Count -gt 1) {
                $items = foreach ($item in $area.Cells) {
                    $value = $item.Value2
                    if ($value -is [int]) { $item.Text } else { $value }
                }
                $spills["$index"] = @{ width=$area.Columns.Count; values=@($items) }
            }
        }
        $v = $cell.Value2
        if ($v -is [int]) { $cell.Text }
        elseif ($null -eq $v) { '' }
        else { $v }
    }
    [Console]::WriteLine((@{ spills=$spills; locale=[Globalization.CultureInfo]::CurrentCulture.Name; build=$excel.Build; version=$excel.Version; values=$values; today=[DateTime]::Today.ToOADate(); now=[DateTime]::Now.ToOADate() } | ConvertTo-Json -Depth 6 -Compress))
} finally {
    if ($book) { $book.Close($false) }
    if ($excel) { $excel.Quit() }
}
