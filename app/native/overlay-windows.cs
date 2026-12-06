// Windows 오버레이 HWND에 WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW를 적용하는 헬퍼.
// 빌드 시 csc.exe로 미리 컴파일해 두고 런타임에는 exe만 실행한다.
// (PowerShell Add-Type은 실행할 때마다 C#을 컴파일해 느린 PC에서 타임아웃이 난다.)
using System;
using System.Globalization;
using System.Runtime.InteropServices;

internal static class Program
{
    // Marshal.SetLastWin32Error는 protected라 PowerShell 5.1에서 호출할 수 없다.
    // 같은 일을 하는 kernel32 SetLastError를 직접 부른다.
    [DllImport("kernel32.dll")]
    private static extern void SetLastError(uint dwErrCode);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    private const uint GA_ROOT = 2;

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, out int tokenInformation, uint tokenInformationLength, out uint returnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);

    private const uint TOKEN_QUERY = 0x0008;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const int TokenElevation = 20;

    private static bool IsProcessElevated(IntPtr process)
    {
        IntPtr token;
        if (!OpenProcessToken(process, TOKEN_QUERY, out token)) return false;
        try
        {
            int elevated;
            uint length;
            if (!GetTokenInformation(token, TokenElevation, out elevated, 4, out length)) return false;
            return elevated != 0;
        }
        finally
        {
            CloseHandle(token);
        }
    }

    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_NOACTIVATE = 0x08000000;
    private const long WS_EX_TOOLWINDOW = 0x00000080;
    // WS_EX_TRANSPARENT는 의도적으로 설정하지 않는다. Electron의
    // setIgnoreMouseEvents가 클릭 통과를 담당하며, 이 비트를 강제하면
    // 오버레이를 여는 Ctrl+Shift 클릭을 받을 수 없다.
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOACTIVATE = 0x0010;

    private static int Main(string[] args)
    {
        ulong hwndValue = 0;
        bool topmost = false;
        bool queryStyle = false;
        bool elevation = false;
        uint elevationPid = 0;
        int hitX = int.MinValue, hitY = int.MinValue;
        int clickX = int.MinValue, clickY = int.MinValue;
        for (int i = 0; i < args.Length; i++)
        {
            if (string.Equals(args[i], "-Hwnd", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                if (!ulong.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out hwndValue) || hwndValue == 0)
                {
                    Console.Error.WriteLine("overlay-windows: invalid -Hwnd");
                    return 2;
                }
            }
            else if (string.Equals(args[i], "-Elevation", StringComparison.OrdinalIgnoreCase))
            {
                elevation = true;
            }
            else if (string.Equals(args[i], "-Pid", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                if (!uint.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out elevationPid))
                {
                    Console.Error.WriteLine("overlay-windows: invalid -Pid");
                    return 2;
                }
            }
            else if (string.Equals(args[i], "-QueryStyle", StringComparison.OrdinalIgnoreCase))
            {
                queryStyle = true;
            }
            else if (string.Equals(args[i], "-HitTest", StringComparison.OrdinalIgnoreCase) && i + 2 < args.Length)
            {
                if (!int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out hitX)
                    || !int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out hitY))
                {
                    Console.Error.WriteLine("overlay-windows: invalid -HitTest");
                    return 2;
                }
            }
            else if (string.Equals(args[i], "-Click", StringComparison.OrdinalIgnoreCase) && i + 2 < args.Length)
            {
                if (!int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out clickX)
                    || !int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out clickY))
                {
                    Console.Error.WriteLine("overlay-windows: invalid -Click");
                    return 2;
                }
            }
            else if (string.Equals(args[i], "-Topmost", StringComparison.OrdinalIgnoreCase))
            {
                topmost = true;
            }
        }

        // 진단: 게임(및 이 앱)의 관리자 권한 여부. 관리자 권한 게임 포커스 중에는
        // 일반 권한 프로세스의 GetAsyncKeyState가 UIPI로 0을 반환한다.
        if (elevation)
        {
            bool self = IsProcessElevated(GetCurrentProcess());
            int game = -1;
            if (elevationPid != 0)
            {
                IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, elevationPid);
                if (process != IntPtr.Zero)
                {
                    try { game = IsProcessElevated(process) ? 1 : 0; }
                    finally { CloseHandle(process); }
                }
            }
            Console.WriteLine("self={0};game={1}",
                self ? 1 : 0,
                game.ToString(CultureInfo.InvariantCulture));
            return 0;
        }

        // 진단/CI: 실제 OS 클릭이 이 좌표로 전달되는지 확인한다.
        if (clickX != int.MinValue && clickY != int.MinValue)
        {
            if (!SetCursorPos(clickX, clickY))
            {
                Console.Error.WriteLine("overlay-windows: SetCursorPos failed");
                return 1;
            }
            System.Threading.Thread.Sleep(40);
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(40);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
            Console.WriteLine("ok");
            return 0;
        }

        // 진단/CI: 실제 OS 히트테스트가 이 창을 반환하는지 확인한다.
        if (hitX != int.MinValue && hitY != int.MinValue)
        {
            IntPtr hit = WindowFromPoint(new POINT { X = hitX, Y = hitY });
            IntPtr root = hit == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hit, GA_ROOT);
            uint pid = 0;
            if (hit != IntPtr.Zero) GetWindowThreadProcessId(hit, out pid);
            Console.WriteLine("hit={0};root={1};pid={2}",
                hit.ToInt64().ToString(CultureInfo.InvariantCulture),
                (root == IntPtr.Zero ? 0 : root.ToInt64()).ToString(CultureInfo.InvariantCulture),
                pid.ToString(CultureInfo.InvariantCulture));
            return 0;
        }

        if (hwndValue == 0)
        {
            Console.Error.WriteLine("overlay-windows: missing -Hwnd");
            return 2;
        }

        IntPtr window = new IntPtr(unchecked((long)hwndValue));

        if (queryStyle)
        {
            Console.WriteLine(GetWindowLongPtr(window, GWL_EXSTYLE).ToInt64().ToString(CultureInfo.InvariantCulture));
            return 0;
        }

        try
        {
            // 공유 last-error 슬롯을 비워 정상적인 0 스타일과 잘못된 HWND를 구분한다.
            SetLastError(0);
            long style = GetWindowLongPtr(window, GWL_EXSTYLE).ToInt64();
            if (style == 0)
            {
                int code = Marshal.GetLastWin32Error();
                if (code != 0) throw new Exception("GetWindowLongPtr failed (Win32 " + code.ToString(CultureInfo.InvariantCulture) + ")");
            }

            long updated = style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
            SetLastError(0);
            IntPtr previous = SetWindowLongPtr(window, GWL_EXSTYLE, new IntPtr(updated));
            if (previous == IntPtr.Zero)
            {
                int code = Marshal.GetLastWin32Error();
                if (code != 0) throw new Exception("SetWindowLongPtr failed (Win32 " + code.ToString(CultureInfo.InvariantCulture) + ")");
            }

            if (topmost)
            {
                uint flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                if (!SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, flags))
                {
                    throw new Exception("SetWindowPos failed (Win32 " + Marshal.GetLastWin32Error().ToString(CultureInfo.InvariantCulture) + ")");
                }
            }

            Console.WriteLine("ok");
            return 0;
        }
        catch (Exception err)
        {
            Console.Error.WriteLine("overlay-windows: " + err.Message);
            return 1;
        }
    }
}
