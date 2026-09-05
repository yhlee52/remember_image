param(
  [string]$BuildDate = "",
  [int]$MaxZoom = 8
)

$ErrorActionPreference = "Stop"

if ($MaxZoom -ne 8) {
  throw "The application currently expects a zoom 0-8 archive. Use -MaxZoom 8."
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$toolVersion = "1.31.2"
$toolDirectory = Join-Path $projectRoot ".tools\pmtiles-$toolVersion"
$toolPath = Join-Path $toolDirectory "pmtiles.exe"
$outputPath = Join-Path $projectRoot "public\maps\world-z8.pmtiles"
$temporaryOutputPath = "$outputPath.download"

if (-not (Test-Path -LiteralPath $toolPath)) {
  New-Item -ItemType Directory -Force -Path $toolDirectory | Out-Null
  $zipPath = Join-Path $toolDirectory "go-pmtiles.zip"
  $downloadUrl =
    "https://github.com/protomaps/go-pmtiles/releases/download/v$toolVersion/" +
    "go-pmtiles_${toolVersion}_Windows_x86_64.zip"

  Write-Host "Downloading the PMTiles CLI..."
  Invoke-WebRequest -Uri $downloadUrl -OutFile $zipPath
  Expand-Archive -LiteralPath $zipPath -DestinationPath $toolDirectory -Force
}

if ($BuildDate) {
  $sourceUrl = "https://build.protomaps.com/$BuildDate.pmtiles"
  Invoke-WebRequest -Uri $sourceUrl -Method Head | Out-Null
} else {
  $sourceUrl = $null
  for ($daysAgo = 0; $daysAgo -le 7; $daysAgo++) {
    $candidateDate = (Get-Date).ToUniversalTime().AddDays(-$daysAgo).ToString("yyyyMMdd")
    $candidateUrl = "https://build.protomaps.com/$candidateDate.pmtiles"
    try {
      Invoke-WebRequest -Uri $candidateUrl -Method Head -ErrorAction Stop | Out-Null
      $sourceUrl = $candidateUrl
      break
    } catch {
      Write-Host "No build found for $candidateDate. Trying the previous day..."
    }
  }

  if (-not $sourceUrl) {
    throw "Could not find a Protomaps daily build from the last eight days."
  }
}

if (Test-Path -LiteralPath $temporaryOutputPath) {
  Remove-Item -LiteralPath $temporaryOutputPath -Force
}

Write-Host "Extracting the global zoom 0-8 map from $sourceUrl"
& $toolPath extract $sourceUrl $temporaryOutputPath --maxzoom=$MaxZoom --overfetch=0
if ($LASTEXITCODE -ne 0) {
  throw "PMTiles extraction failed with exit code $LASTEXITCODE."
}

Move-Item -LiteralPath $temporaryOutputPath -Destination $outputPath -Force
Write-Host "Detailed offline map updated: $outputPath"
