<#
.SYNOPSIS
  Starts AbsolvID on a local kind cluster. The UI ends up on http://localhost:8080.

.EXAMPLE
  ./scripts/start.ps1                      # everything: cluster, images, workloads (first run ~5 min)
.EXAMPLE
  ./scripts/start.ps1 -Service frontend    # rebuild and redeploy one service after a code change
.EXAMPLE
  ./scripts/start.ps1 -FrontendDev         # UI with hot reload on http://localhost:5173, using the running cluster
.EXAMPLE
  ./scripts/start.ps1 -SkipBuild           # re-apply infrastructure and manifests, keep the loaded images
#>
param(
  [ValidateSet('stream-simulator', 'archive-worker', 'api-gateway', 'frontend')]
  [string]$Service,
  [switch]$FrontendDev,
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Continue'   # native tools write progress to stderr; failures are checked via exit codes
$root      = Split-Path -Parent $PSScriptRoot
$cluster   = 'absolvid'
$namespace = 'absolvid'
$services  = 'stream-simulator', 'archive-worker', 'api-gateway', 'frontend'
$url       = 'http://localhost:8080'

function Step([string]$text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Fail([string]$text) { Write-Host "ERROR: $text" -ForegroundColor Red; exit 1 }
function Check([string]$what) { if ($LASTEXITCODE -ne 0) { Fail "$what failed (exit $LASTEXITCODE)" } }

function Assert-Tools([string[]]$tools) {
  # winget installs kind without adding it to PATH for already-open shells
  if (-not (Get-Command kind -ErrorAction SilentlyContinue) -and $env:LOCALAPPDATA) {
    $kind = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet" -Filter kind.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($kind) { $env:PATH = "$($kind.DirectoryName);$env:PATH" }
  }
  foreach ($t in $tools) {
    if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { Fail "'$t' is not installed or not on PATH (see README, Prerequisites)" }
  }
  docker info *> $null
  if ($LASTEXITCODE -ne 0) { Fail 'Docker is not running. Start Docker Desktop and try again.' }
}

function Build-Image([string]$svc) {
  Step "Building $svc"
  docker build -t "absolvid-${svc}:local" (Join-Path $root "services/$svc")
  Check "docker build $svc"
  kind load docker-image "absolvid-${svc}:local" --name $cluster
  Check "kind load $svc"
}

# ── frontend dev mode ────────────────────────────────────────────────────
if ($FrontendDev) {
  Assert-Tools @('npm')
  try { Invoke-WebRequest "$url/health" -UseBasicParsing -TimeoutSec 3 | Out-Null }
  catch { Write-Host "Note: $url is not answering. Run ./scripts/start.ps1 first so /api and /media have a backend." -ForegroundColor Yellow }
  Push-Location (Join-Path $root 'services/frontend')
  if (-not (Test-Path node_modules)) { npm ci; Check 'npm ci' }
  Write-Host "UI with hot reload: http://localhost:5173 (API, events and video come from $url)" -ForegroundColor Green
  npm run dev
  Pop-Location
  exit 0
}

Assert-Tools @('docker', 'kind', 'kubectl', 'terraform')

# ── redeploy a single service ────────────────────────────────────────────
if ($Service) {
  Build-Image $Service
  kubectl rollout restart "deployment/$Service" -n $namespace; Check 'rollout restart'
  kubectl rollout status "deployment/$Service" -n $namespace --timeout=180s; Check 'rollout status'
  Write-Host "`n$Service redeployed. UI: $url" -ForegroundColor Green
  exit 0
}

# ── full start ───────────────────────────────────────────────────────────
Push-Location (Join-Path $root 'terraform')
try {
  Step 'Terraform init'
  terraform init -input=false | Out-Null; Check 'terraform init'

  $existing = kind get clusters 2>$null
  if ($existing -notcontains $cluster) {
    Step 'Creating the kind cluster (1 control-plane + 2 workers)'
    # quoted: Windows PowerShell would split an unquoted -target=a.b at the dot
    $applyArgs = @('-target=null_resource.kubeconfig_update', '-auto-approve', '-input=false')
    # The cluster was deleted outside Terraform (kind delete, Docker reset), but the
    # state still lists it, so a plain apply would think it exists and the next step
    # would fail with "connection refused". Recreate it; the namespace, ConfigMap,
    # Secret and volumes are found missing on refresh and recreated by the next apply.
    if ((terraform state list 2>$null) -contains 'null_resource.kind_cluster') {
      Write-Host 'Terraform state lists a cluster that no longer exists: recreating it.'
      $applyArgs += '-replace=null_resource.kind_cluster'
    }
    terraform apply @applyArgs; Check 'terraform apply (cluster)'
  } else {
    kind export kubeconfig --name $cluster | Out-Null
  }

  Step 'Applying namespace, config, secret and volumes'
  terraform apply -auto-approve -input=false; Check 'terraform apply'
} finally { Pop-Location }

$hadWorkloads = [bool](kubectl get deployment -n $namespace -o name 2>$null)

if (-not $SkipBuild) { foreach ($s in $services) { Build-Image $s } }

Step 'Deploying workloads'
kubectl apply -f (Join-Path $root 'k8s'); Check 'kubectl apply'
if ($hadWorkloads -and -not $SkipBuild) {
  # same :local tag, so running pods only pick up the new images after a restart
  kubectl rollout restart deployment -n $namespace | Out-Null
}
kubectl rollout status deployment -n $namespace --timeout=300s; Check 'rollout status'

kubectl get pods -n $namespace -o wide
Write-Host "`nAbsolvID is running: $url" -ForegroundColor Green
Write-Host 'Stop and delete everything with: ./scripts/stop.ps1'
if ($IsWindows -or $env:OS -eq 'Windows_NT') { Start-Process $url }
