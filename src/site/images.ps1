# Picture work for the website with what Windows already has. No picture leaves this computer.
#   -Mode resize -In <picture> -Out <jpg|png> -Max <px>     re-encode (drops camera data)
#   -Mode color  -In <picture|ico>                          prints the main colour as #rrggbb
#   -Mode stills -In <video> -Out <folder> -Name <prefix> -Count <n>
param([string]$Mode, [string]$In, [string]$Out, [int]$Max = 1920, [string]$Name, [int]$Count = 1)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function Open-Picture($file) {
  if ($file -match '\.ico$') { $icon = New-Object System.Drawing.Icon $file, 256, 256; return $icon.ToBitmap() }
  return [System.Drawing.Image]::FromFile($file)
}

if ($Mode -eq 'resize') {
  $picture = Open-Picture $In
  $scale = [Math]::Min(1.0, $Max / [Math]::Max($picture.Width, $picture.Height))
  $w = [Math]::Max(1, [int]($picture.Width * $scale)); $h = [Math]::Max(1, [int]($picture.Height * $scale))
  $bitmap = New-Object System.Drawing.Bitmap $w, $h
  $canvas = [System.Drawing.Graphics]::FromImage($bitmap)
  $canvas.InterpolationMode = 'HighQualityBicubic'; $canvas.PixelOffsetMode = 'HighQuality'
  if ($Out -match '\.png$') { $canvas.DrawImage($picture, 0, 0, $w, $h); $bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png) }
  else {
    $canvas.Clear([System.Drawing.Color]::Black); $canvas.DrawImage($picture, 0, 0, $w, $h)
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
    $options = New-Object System.Drawing.Imaging.EncoderParameters 1
    $options.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]82)
    $bitmap.Save($Out, $codec, $options)
  }
  "${w}x${h}"
}
elseif ($Mode -eq 'color') {
  $small = New-Object System.Drawing.Bitmap (Open-Picture $In), 32, 32
  $sum = @{}
  for ($x = 0; $x -lt 32; $x++) { for ($y = 0; $y -lt 32; $y++) {
    $c = $small.GetPixel($x, $y)
    if ($c.A -lt 128 -or $c.GetSaturation() -lt 0.35 -or $c.GetBrightness() -lt 0.15 -or $c.GetBrightness() -gt 0.85) { continue }
    $key = [int]($c.GetHue() / 30) % 12
    if (-not $sum[$key]) { $sum[$key] = @(0, 0, 0, 0) }
    $sum[$key][0]++; $sum[$key][1] += $c.R; $sum[$key][2] += $c.G; $sum[$key][3] += $c.B
  } }
  $best = $sum.Values | Sort-Object { $_[0] } -Descending | Select-Object -First 1
  if ($best -and $best[0] -ge 30) { '#{0:x2}{1:x2}{2:x2}' -f [int]($best[1] / $best[0]), [int]($best[2] / $best[0]), [int]($best[3] / $best[0]) }
}
elseif ($Mode -eq 'stills') {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Media.Editing.MediaClip, Windows.Media.Editing, ContentType = WindowsRuntime]
  $null = [Windows.Media.Editing.MediaComposition, Windows.Media.Editing, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.ImageStream, Windows.Graphics, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  function Wait-For($operation, $type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $task.Wait(); $task.Result }
  $file = Wait-For ([Windows.Storage.StorageFile]::GetFileFromPathAsync($In)) ([Windows.Storage.StorageFile])
  $clip = Wait-For ([Windows.Media.Editing.MediaClip]::CreateFromFileAsync($file)) ([Windows.Media.Editing.MediaClip])
  $size = $clip.GetVideoEncodingProperties()
  $scale = [Math]::Min(1.0, $Max / [Math]::Max($size.Width, $size.Height))
  $composition = New-Object Windows.Media.Editing.MediaComposition
  # PowerShell sees the clip list as a bare COM object: call Add through its interface.
  $list = [System.Collections.Generic.ICollection`1].MakeGenericType([Windows.Media.Editing.MediaClip])
  $null = $list.GetMethod('Add').Invoke($composition.Clips, @($clip))
  for ($i = 1; $i -le $Count; $i++) {
    $at = [TimeSpan]::FromSeconds($clip.OriginalDuration.TotalSeconds * $i / ($Count + 1))
    $still = Wait-For ($composition.GetThumbnailAsync($at, [int]($size.Width * $scale), 0, [Windows.Media.Editing.VideoFramePrecision]::NearestFrame)) ([Windows.Graphics.Imaging.ImageStream])
    $target = Join-Path $Out ($Name + $(if ($Count -gt 1) { '-' + $i }) + '.jpg')
    $reader = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($still)
    $writer = [IO.File]::Create($target)
    try { $reader.CopyTo($writer) } finally { $writer.Close(); $reader.Close() }
    Split-Path $target -Leaf
  }
}
else { throw "unknown mode: $Mode" }
