param(
    [string]$Source = (Join-Path $PSScriptRoot '..\..\logo tk.png')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$projectRoot = Split-Path $PSScriptRoot -Parent
$sourceImage = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $Source).Path)

function Save-LogoCanvas {
    param([string]$Path, [int]$Width, [int]$Height, [int]$LogoSize, [string]$Background = '#FFFFFF')
    $parent = Split-Path $Path -Parent
    if (!(Test-Path -LiteralPath $parent)) {
        [System.IO.Directory]::CreateDirectory($parent) | Out-Null
    }
    $bitmap = [System.Drawing.Bitmap]::new($Width, $Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.Clear([System.Drawing.ColorTranslator]::FromHtml($Background))
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $ratio = [Math]::Min($LogoSize / $sourceImage.Width, $LogoSize / $sourceImage.Height)
        $drawWidth = [int][Math]::Round($sourceImage.Width * $ratio)
        $drawHeight = [int][Math]::Round($sourceImage.Height * $ratio)
        $x = [int][Math]::Round(($Width - $drawWidth) / 2)
        $y = [int][Math]::Round(($Height - $drawHeight) / 2)
        $graphics.DrawImage($sourceImage, $x, $y, $drawWidth, $drawHeight)
        $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

try {
    Save-LogoCanvas (Join-Path $projectRoot 'public\assets\logo-tk.png') 512 512 512
    foreach ($size in @(192, 512)) {
        Save-LogoCanvas (Join-Path $projectRoot "public\icons\icon-$size.png") $size $size ([int]($size * .72))
    }
    Save-LogoCanvas (Join-Path $projectRoot 'public\icons\icon-maskable-512.png') 512 512 286
    Save-LogoCanvas (Join-Path $projectRoot 'public\icons\apple-touch-icon.png') 180 180 130
    Save-LogoCanvas (Join-Path $projectRoot 'public\icons\favicon-32.png') 32 32 32

    $res = Join-Path $projectRoot 'android\app\src\main\res'
    $densities = @{ mdpi = 1; hdpi = 1.5; xhdpi = 2; xxhdpi = 3; xxxhdpi = 4 }
    foreach ($density in $densities.Keys) {
        $scale = $densities[$density]
        $iconSize = [int](48 * $scale)
        foreach ($name in @('ic_launcher', 'ic_launcher_round')) {
            # An inset square also fits inside circular launcher masks.
            Save-LogoCanvas (Join-Path $res "mipmap-$density\$name.png") $iconSize $iconSize ([int]($iconSize * .66))
        }
        $foregroundSize = [int](108 * $scale)
        Save-LogoCanvas (Join-Path $res "mipmap-$density\ic_launcher_foreground.png") $foregroundSize $foregroundSize ([int]($foregroundSize * .43)) 'Transparent'
    }

    # Replace each existing launch bitmap at its original resolution.
    $splashPaths = [System.IO.Directory]::GetFiles($res, 'splash.png', [System.IO.SearchOption]::AllDirectories)
    foreach ($path in $splashPaths) {
        $previous = [System.Drawing.Image]::FromFile($path)
        $width = $previous.Width
        $height = $previous.Height
        $previous.Dispose()
        $logoSize = [int]([Math]::Min($width, $height) * .28)
        Save-LogoCanvas $path $width $height $logoSize '#F6F7F2'
    }
    # Android 12+ reserves a circular safe area within a 288dp splash icon.
    Save-LogoCanvas (Join-Path $res 'drawable-nodpi\splash_icon.png') 864 864 396 'Transparent'
    'Logo web, homescreen, launcher Android, dan splash screen berhasil dibuat.'
} finally {
    $sourceImage.Dispose()
}
