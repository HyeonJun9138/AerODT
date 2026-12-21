param([Parameter(Mandatory=$true)][string]$ReportPath,
      [Parameter(Mandatory=$true)][string]$PdfPath)
$ErrorActionPreference = 'Stop'
$wordApp = New-Object -ComObject Word.Application
$wordApp.Visible = $false
$wordApp.DisplayAlerts = 0
try {
    $reportDoc = $wordApp.Documents.Open($ReportPath, $false, $true)
    $null = $reportDoc.Fields.Update()
    foreach ($section in $reportDoc.Sections) {
        foreach ($header in $section.Headers) { $null = $header.Range.Fields.Update() }
        foreach ($footer in $section.Footers) { $null = $footer.Range.Fields.Update() }
    }
    $reportDoc.Repaginate()
    $reportDoc.ExportAsFixedFormat($PdfPath, 17)
    $pageCount = $reportDoc.ComputeStatistics(2)
    $reportDoc.Close(0)
    Write-Output "Word PDF exported after field update; pages=$pageCount"
} finally {
    $wordApp.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wordApp) | Out-Null
}
