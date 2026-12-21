$ErrorActionPreference = 'Continue'
$base = 'http://localhost:3000/api'
function Call($method, $path, $body, $token) {
  $h = @{}
  if ($token) { $h['Authorization'] = "Bearer $token" }
  try {
    $args = @{ Method = $method; Uri = "$base$path"; Headers = $h; ContentType = 'application/json'; UseBasicParsing = $true }
    if ($body) { $args['Body'] = ($body | ConvertTo-Json -Depth 6) }
    $r = Invoke-WebRequest @args
    return @{ status = [int]$r.StatusCode; json = ($r.Content | ConvertFrom-Json) }
  } catch {
    $code = 0; $text = ''
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode; try { $text = (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } catch {} }
    return @{ status = $code; json = $null; text = $text }
  }
}
function Login($email, $client) {
  $r = Call 'POST' '/auth/login' @{ email = $email; password = 'Password123!'; tenantSlug = 'acme-hr'; client = $client } $null
  return $r
}
function Show($label, $r) { Write-Host ("{0,-46} -> {1} {2}" -f $label, $r.status, $r.text) }

$owner = Login 'owner@acme.test' 'admin'
Show 'owner admin login' $owner
$ot = $owner.json.tokens.accessToken
Write-Host ('owner permissions count: ' + $owner.json.user.permissions.Count)

$imp = Call 'POST' '/company-categories/import' @{ rows = @(
  @{ bankName = 'HDFC Bank'; companyName = 'Infosys'; companyCategory = 'CAT A'; row = 2 },
  @{ bankName = 'ICICI Bank'; companyName = 'TCS'; companyCategory = 'CAT B'; row = 3 },
  @{ bankName = ''; companyName = 'Bad'; companyCategory = 'X'; row = 4 }) } $ot
Show 'company import' $imp
if ($imp.json) { Write-Host ($imp.json | ConvertTo-Json -Depth 5 -Compress) }

$list = Call 'GET' '/company-categories' $null $ot
Show 'company list (owner)' $list

$app = Login 'business.head@acme.test' 'app'
Show 'business head app login' $app
$at = $app.json.tokens.accessToken
Show 'company list (app user)' (Call 'GET' '/company-categories' $null $at)
Show 'company import (app user, expect 403)' (Call 'POST' '/company-categories/import' @{ rows = @(@{ bankName = 'a'; companyName = 'b'; companyCategory = 'c' }) } $at)
$adminTry = Login 'business.head@acme.test' 'admin'
Show 'business head ADMIN login (expect 403)' $adminTry

$rev = Call 'POST' '/reviews' @{ reviewerName = 'Smoke Tester'; rating = 5; comment = 'Great service from MoneyZone'; city = 'Chennai'; loanType = 'PL' } $at
Show 'app submits review' $rev
$pub1 = Call 'GET' '/website/reviews/public?tenantSlug=acme-hr' $null $null
Write-Host ('public reviews before approve: ' + $pub1.json.reviews.Count)
$all = Call 'GET' '/reviews?status=PENDING' $null $ot
Show 'admin lists pending reviews' $all
$id = $rev.json.id
if (-not $id) { $id = $rev.json.review.id }
Show 'admin approves review' (Call 'PATCH' "/reviews/$id" @{ status = 'APPROVED' } $ot)
$pub2 = Call 'GET' '/website/reviews/public?tenantSlug=acme-hr' $null $null
Write-Host ('public reviews after approve: ' + $pub2.json.reviews.Count)

# delegation
$acc = Call 'GET' '/access' $null $ot
Show 'access list (owner)' $acc
$target = $acc.json.users | Where-Object { $_.email -eq 'business.head@acme.test' } | Select-Object -First 1
$perms = @($target.permissions) + @('admin.panel.access','company.view','company.manage','review.view','review.manage') | Select-Object -Unique
Show 'grant admin access to business head' (Call 'PATCH' "/access/users/$($target.id)" @{ permissions = $perms } $ot)
$adminAfter = Login 'business.head@acme.test' 'admin'
Show 'business head ADMIN login (expect 200)' $adminAfter
$dt = $adminAfter.json.tokens.accessToken
Show 'delegated: company list' (Call 'GET' '/company-categories' $null $dt)
Show 'delegated: access page (expect 403)' (Call 'GET' '/access' $null $dt)
# revert
$orig = @($target.permissions)
Show 'revoke (restore original permissions)' (Call 'PATCH' "/access/users/$($target.id)" @{ permissions = $orig } $ot)
Show 'business head ADMIN login (expect 403)' (Login 'business.head@acme.test' 'admin')
