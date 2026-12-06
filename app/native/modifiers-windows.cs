// Windows 수식 키/마우스 버튼 상태를 읽어 한 줄씩 출력하는 헬퍼.
// PowerShell GetAsyncKeyState 스크립트를 대체한다(시작 지연·실행 정책·백신 간섭 제거).
//
// 비트: 1=Control, 2=Shift, 4=Alt, 8=Meta(Win), 16=Left, 32=Right
// 상태가 바뀌면 즉시, 그 외에는 50ms마다 heartbeat를 출력한다.
using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

internal static class Program
{
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);

    private const int VK_LBUTTON = 0x01;
    private const int VK_RBUTTON = 0x02;
    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12; // Alt
    private const int VK_LWIN = 0x5B;
    private const int VK_RWIN = 0x5C;

    private static bool Down(int key)
    {
        return (GetAsyncKeyState(key) & 0x8000) != 0;
    }

    private static int ReadState()
    {
        int state = 0;
        if (Down(VK_CONTROL)) state |= 1;
        if (Down(VK_SHIFT)) state |= 2;
        if (Down(VK_MENU)) state |= 4;
        if (Down(VK_LWIN) || Down(VK_RWIN)) state |= 8;
        if (Down(VK_LBUTTON)) state |= 16;
        if (Down(VK_RBUTTON)) state |= 32;
        return state;
    }

    private static int Main(string[] args)
    {
        // 진단/CI용 단발 조회. 일반 실행은 상태 스트림을 계속 출력한다.
        if (args.Length > 0 && string.Equals(args[0], "--once", StringComparison.OrdinalIgnoreCase))
        {
            Console.WriteLine(ReadState().ToString(CultureInfo.InvariantCulture));
            return 0;
        }

        int previous = -1;
        Stopwatch beat = Stopwatch.StartNew();
        while (true)
        {
            int state = ReadState();
            if (state != previous || beat.ElapsedMilliseconds >= 50)
            {
                Console.Out.WriteLine(state.ToString(CultureInfo.InvariantCulture));
                Console.Out.Flush();
                previous = state;
                beat.Restart();
            }
            Thread.Sleep(8);
        }
    }
}
