$ErrorActionPreference = 'Stop'
Add-Type @'
using System.Runtime.InteropServices;
public static class GenshinOverlayKeys {
    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int key);
}
'@
$previous = -1
# 상태 변화는 즉시 출력하고, 변화가 없어도 100ms마다 heartbeat를 출력한다.
# main은 350ms 이상 sample이 없으면 입력을 통과 상태로 복구하므로 heartbeat가 필수다.
$beat = [Diagnostics.Stopwatch]::StartNew()
while ($true) {
    $state = 0
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x11) -lt 0) { $state = $state -bor 1 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x10) -lt 0) { $state = $state -bor 2 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x12) -lt 0) { $state = $state -bor 4 }
    if (([GenshinOverlayKeys]::GetAsyncKeyState(0x5B) -lt 0) -or ([GenshinOverlayKeys]::GetAsyncKeyState(0x5C) -lt 0)) { $state = $state -bor 8 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x01) -lt 0) { $state = $state -bor 16 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x02) -lt 0) { $state = $state -bor 32 }
    if ($state -ne $previous -or $beat.ElapsedMilliseconds -ge 100) {
        [Console]::Out.WriteLine($state)
        [Console]::Out.Flush()
        $previous = $state
        $beat.Restart()
    }
    Start-Sleep -Milliseconds 8
}
