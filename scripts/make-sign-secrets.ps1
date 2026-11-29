#Requires -Version 5.1
<#
.SYNOPSIS
  一键把代码签名证书转换成 GitHub Actions Secrets 所需的值，并做有效性校验。

.DESCRIPTION
  两种证书来源（二选一）：
    1) PFX 文件 → 输出 <前缀>_SIGN_CERT_B64 + <前缀>_SIGN_CERT_PASSWORD
    2) 本机证书存储指纹 → 输出 <前缀>_SIGN_THUMBPRINT（仅自托管 runner 可用）

  校验项：文件可读、密码正确、含私钥、含 Code Signing EKU、在有效期内、是否自签。
  私钥与 base64 只在内存和剪贴板中流转；本脚本不写任何文件。
  未指定 -PfxPath / -Thumbprint 时，自动列出本机可用的代码签名证书并给出用法提示。

.PARAMETER PfxPath
  CA 签发的 .pfx / .p12 文件路径。

.PARAMETER CertificatePassword
  PFX 密码。省略时先读 <前缀>_SIGN_CERT_PASSWORD 环境变量，仍为空则交互式提示（不回显）。

.PARAMETER Thumbprint
  证书存储中的 SHA1 指纹（40 位十六进制），用 Get-ChildItem Cert:\CurrentUser\My 查询。

.PARAMETER ListStore
  仅列出本机带私钥的代码签名证书（插上 UKey / 安装云签名客户端后再看）。

.PARAMETER NoClipboard
  不写剪贴板，把完整 base64 打印到 stdout（适合远程会话或需要复制文本的场景）。

.PARAMETER Prefix
  Secret 前缀：AFM（默认，A File Manager）或 THS（ths-linker）。

.EXAMPLE
  pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\make-sign-secrets.ps1 -PfxPath C:\certs\afm.pfx

.EXAMPLE
  pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\make-sign-secrets.ps1 -ListStore

.EXAMPLE
  pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\make-sign-secrets.ps1 -Thumbprint 205330CE5E66... -NoClipboard
#>
param(
    [string]$PfxPath = "",
    [string]$CertificatePassword = "",
    [string]$Thumbprint = "",
    [switch]$ListStore,
    [switch]$NoClipboard,
    [ValidateSet('AFM', 'THS')]
    [string]$Prefix = 'AFM'
)

$ErrorActionPreference = 'Stop'
$codeSigningOid = '1.3.6.1.5.5.7.3.3'
$secretPrefix = "${Prefix}_SIGN"

function Write-Section {
    param([string]$Title)
    Write-Host ([Environment]::NewLine + "=== $Title ===") -ForegroundColor Cyan
}

function Read-PfxPassword {
    param([string]$SecretPrefix)

    if ($CertificatePassword) { return $CertificatePassword }
    $fromEnv = [Environment]::GetEnvironmentVariable("${SecretPrefix}_CERT_PASSWORD")
    if ($fromEnv) { return $fromEnv }

    $secure = Read-Host "${SecretPrefix}_CERT_PASSWORD（不回显）" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
}

function Assert-CodeSigningCert {
    param(
        [Parameter(Mandatory = $true)]$Cert,
        [Parameter(Mandatory = $true)][string]$Source
    )

    if (-not $Cert.HasPrivateKey) {
        throw "$Source：证书不含私钥，无法签名（需要导出时包含私钥的 PFX）"
    }
    $eku = @($Cert.EnhancedKeyUsageList | Where-Object {
        $_.ObjectId -eq $codeSigningOid -or $_.FriendlyName -match 'Code Signing|代码签名'
    })
    if ($eku.Count -eq 0) {
        $actual = (@($Cert.EnhancedKeyUsageList | ForEach-Object { $_.FriendlyName }) -join ', ')
        throw "$Source：证书没有 Code Signing EKU（实际：$actual）。TLS / 加密证书不能给 exe 签名。"
    }

    $now = Get-Date
    if ($Cert.NotAfter -lt $now) {
        throw "$Source：证书已于 $($Cert.NotAfter.ToString('yyyy-MM-dd')) 过期"
    }
    if ($Cert.NotBefore -gt $now) {
        throw "$Source：证书尚未生效（$($Cert.NotBefore.ToString('yyyy-MM-dd'))）"
    }
    if ($Cert.Subject -eq $Cert.Issuer) {
        Write-Warning "$Source：这是自签证书，SmartScreen 不会信任它；请改用 CA 签发的 OV / EV 代码签名证书。"
    }

    Write-Host "  Subject   : $($Cert.Subject)" -ForegroundColor Green
    Write-Host "  Issuer    : $($Cert.Issuer)"
    Write-Host "  有效期至  : $($Cert.NotAfter.ToString('yyyy-MM-dd'))"
    Write-Host "  SHA1 指纹 : $($Cert.Thumbprint)"
}

function Copy-SecretValue {
    param(
        [Parameter(Mandatory = $true)][string]$Value,
        [Parameter(Mandatory = $true)][string]$Name
    )

    if (-not $NoClipboard) {
        try {
            Set-Clipboard -Value $Value -ErrorAction Stop
            Write-Host "  $Name : 已复制到剪贴板" -ForegroundColor Green
            return
        } catch {
            Write-Warning "剪贴板不可用（$($_.Exception.Message)），改为打印明文。"
        }
    }
    Write-Host "  $Name :" -ForegroundColor Green
    Write-Host "----- BEGIN $Name -----"
    Write-Host $Value
    Write-Host "----- END $Name -----"
}

function Show-StoreCertificates {
    Write-Section "本机可用的代码签名证书"
    $stores = @('Cert:\CurrentUser\My', 'Cert:\LocalMachine\My')
    $found = @()
    foreach ($store in $stores) {
        $items = Get-ChildItem -LiteralPath $store -ErrorAction SilentlyContinue | Where-Object {
            $_.HasPrivateKey -and (@($_.EnhancedKeyUsageList | Where-Object {
                $_.ObjectId -eq $codeSigningOid -or $_.FriendlyName -match 'Code Signing|代码签名'
            }).Count -gt 0)
        }
        if ($items) { $found += $items }
    }
    if ($found.Count -eq 0) {
        Write-Host "未找到带私钥的代码签名证书。" -ForegroundColor DarkYellow
        Write-Host "  若使用 UKey / 云签名，请先插入 Key 或启动客户端并导入证书，再运行本脚本。"
        Write-Host "  若使用 PFX，请直接传入 -PfxPath。"
        return
    }
    $found | Select-Object @{n='Store';e={$_.PSParentPath}}, Subject, Issuer, NotAfter, Thumbprint |
        Format-List | Out-String -Width 300 | Write-Host
    Write-Host "把上面某张证书的 Thumbprint 作为 -Thumbprint 参数传入，即可生成 ${secretPrefix}_THUMBPRINT。"
}

# ---- 入口 ----
if ($PfxPath -and $Thumbprint) {
    throw "PFX 与指纹二选一，不要同时提供。"
}
if (-not $PfxPath -and -not $Thumbprint -and -not $ListStore) {
    Show-StoreCertificates
    Write-Section "用法"
    Write-Host "  PFX 文件     : -PfxPath C:\certs\afm.pfx"
    Write-Host "  证书存储指纹 : -Thumbprint <40 位 SHA1>"
    Write-Host "  仅列出证书   : -ListStore"
    Write-Host "  另一个软件   : -Prefix THS"
    return
}
if ($ListStore) {
    Show-StoreCertificates
    if (-not $PfxPath -and -not $Thumbprint) { return }
}

if ($PfxPath) {
    $fullPath = [IO.Path]::GetFullPath($PfxPath)
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        throw "PFX 文件不存在: $fullPath"
    }
    $password = Read-PfxPassword -SecretPrefix $secretPrefix
    if (-not $password) { throw "PFX 密码为空。" }

    Write-Section "校验 PFX 证书"
    Write-Host "  文件: $fullPath"
    try {
        $bytes = [IO.File]::ReadAllBytes($fullPath)
        $flags = [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable
        $cert = New-Object -TypeName 'System.Security.Cryptography.X509Certificates.X509Certificate2' `
            -ArgumentList $bytes, $password, $flags
    } catch {
        throw "读取 PFX 失败（文件损坏或密码错误）: $($_.Exception.Message)"
    }
    Assert-CodeSigningCert -Cert $cert -Source 'PFX'

    $base64 = [Convert]::ToBase64String($bytes)
    Write-Section "GitHub Secrets → Settings → Secrets and variables → Actions"
    Copy-SecretValue -Value $base64 -Name "${secretPrefix}_CERT_B64"
    Write-Host "  ${secretPrefix}_CERT_PASSWORD : 就是上面输入的密码（明文填写，GitHub 会加密存储）"
    Write-Host ""
    Write-Host "注意：base64 里含私钥，等同证书本身。不要提交到仓库、不要贴到聊天/工单里。"
    Write-Host "      换证书时两个 Secret 要一起替换；签名步骤在 CI 上传 Release 之前执行。"
}

if ($Thumbprint) {
    $normalized = ($Thumbprint -replace '\s', '').ToUpperInvariant()
    if ($normalized -notmatch '^[0-9A-F]{40}$') {
        throw "指纹格式不对：应为 40 位 SHA1 十六进制，实际为 '$normalized'。"
    }
    Write-Section "校验证书存储中的证书"
    $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$normalized" -ErrorAction SilentlyContinue
    if (-not $cert) {
        $cert = Get-Item -LiteralPath "Cert:\LocalMachine\My\$normalized" -ErrorAction SilentlyContinue
    }
    if (-not $cert) {
        throw "找不到指纹为 $normalized 的证书；用 -ListStore 查看可用证书。"
    }
    Assert-CodeSigningCert -Cert $cert -Source '证书存储'

    Write-Section "GitHub Secrets → Settings → Secrets and variables → Actions"
    Copy-SecretValue -Value $normalized -Name "${secretPrefix}_THUMBPRINT"
    Write-Warning "指纹方案需要证书已安装到 runner。GitHub 托管 runner 没有你的 UKey / 云签名客户端，"
    Write-Warning "只有自托管 runner 才能用；托管 runner 请改用 PFX 方案。"
}
