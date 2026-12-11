$ErrorActionPreference='Stop'
$dir = 'D:\three child\美术资源\美术资源\'
$files = @('微信图片_20261210233233_10873_7018.jpg','微信图片_20261210233515_10874_7018.jpg')
$info = @()
foreach ($f in $files) {
  $raw = & mcode-tools upload_temp_url ($dir + $f) 2>$null | Out-String
  $j = ($raw -split '(?m)^\{' | Where-Object { $_ -match 'temp_url' }) -join '{'
  $obj = $j | ConvertFrom-Json
  $info += @{ url = $obj.temp_url; prompt = 'Describe this image in detail for a game-art reference: what character/object it shows, the view (front/side/back/detail), colors, clothing, pose, and whether it is a 3D-render turntable or a close-up of a limb.' }
}
$argsObj = @{ image_info = $info }
$argsObj | ConvertTo-Json -Depth 5 | Set-Content -Path 'tools\_desc_args.json' -Encoding UTF8
& mcode-tools connector call connector__matrix__describe_images --args-file 'tools\_desc_args.json' 2>$null
