# tools/build-custom-libs.ps1
# Build script for custom compiled external dependencies: date-holidays and plotly.js

$ErrorActionPreference = "Stop"

Write-Host "Building custom pruned vendor bundles from node_modules..."
node tools/build-custom-libs.mjs

Write-Host "`nSuccessfully compiled custom external dependencies!"
Write-Host "Output files:"
Write-Host " - vendor\date-holidays-custom.min.js"
Write-Host " - vendor\plotly-custom.min.js"
