using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

public static class StudioRecoveryDialog
{
    private delegate bool WindowVisitor(IntPtr window, IntPtr context);
    [StructLayout(LayoutKind.Sequential)] private struct Bounds { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Position { public int X, Y; }
    [DllImport("user32")] private static extern bool EnumWindows(WindowVisitor visitor, IntPtr context);
    [DllImport("user32")] private static extern int GetWindowThreadProcessId(IntPtr window, out int processId);
    [DllImport("user32", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder buffer, int capacity);
    [DllImport("user32", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder buffer, int capacity);
    [DllImport("user32")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32")] private static extern bool GetWindowRect(IntPtr window, out Bounds bounds);
    [DllImport("user32")] private static extern bool PrintWindow(IntPtr window, IntPtr target, uint flags);
    [DllImport("user32")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32")] private static extern IntPtr WindowFromPoint(Position point);
    [DllImport("user32")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32")] private static extern bool SetWindowPos(IntPtr window, IntPtr order, int x, int y, int w, int h, uint flags);
    [DllImport("user32")] private static extern bool GetCursorPos(out Position position);
    [DllImport("user32")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32")] private static extern void mouse_event(uint flags, uint x, uint y, int data, UIntPtr info);

    public static IntPtr Find(int processId)
    {
        IntPtr found = IntPtr.Zero;
        int count = 0;
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner == processId && IsWindowVisible(window)) {
                var title = new StringBuilder(160);
                var kind = new StringBuilder(160);
                GetWindowText(window, title, title.Capacity);
                GetClassName(window, kind, kind.Capacity);
                if (title.ToString() == "Recovery Notification" && kind.ToString() == "Qt5QWindowIcon") {
                    found = window; count++;
                }
            }
            return true;
        }, IntPtr.Zero);
        return count == 1 ? found : IntPtr.Zero;
    }

    public static string Capture(IntPtr window, string output)
    {
        Bounds box;
        if (!GetWindowRect(window, out box) || box.Right - box.Left != 516 || box.Bottom - box.Top != 327)
            return "unrecognized_dimensions";
        using (var bitmap = new Bitmap(516, 327)) {
            using (var graphics = Graphics.FromImage(bitmap)) {
                var dc = graphics.GetHdc();
                try { if (!PrintWindow(window, dc, 2)) return "capture_failed"; }
                finally { graphics.ReleaseHdc(dc); }
            }
            bitmap.Save(output, ImageFormat.Png);
            return Fingerprint(bitmap);
        }
    }

    public static string CaptureVisible(int processId, IntPtr window, string output)
    {
        Bounds box;
        if (Find(processId) != window || !GetWindowRect(window, out box)
            || box.Right - box.Left != 516 || box.Bottom - box.Top != 327) return "window_changed";
        bool topmost = (GetWindowLong(window, -20) & 8) != 0;
        try {
            SetForegroundWindow(window);
            if (!topmost) SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, 3);
            System.Threading.Thread.Sleep(900);
            var center = new Position { X = box.Left + 258, Y = box.Top + 163 };
            if (GetAncestor(WindowFromPoint(center), 2) != window) return "not_visible";
            using (var bitmap = new Bitmap(516, 327)) {
                using (var graphics = Graphics.FromImage(bitmap))
                    graphics.CopyFromScreen(box.Left, box.Top, 0, 0, bitmap.Size);
                bitmap.Save(output, ImageFormat.Png);
                return Fingerprint(bitmap);
            }
        } finally {
            if (!topmost && Find(processId) == window)
                SetWindowPos(window, new IntPtr(-2), 0, 0, 0, 0, 3);
        }
    }

    // The white dialog body contains the complete question, icon, Yes and No.
    // Exclude the titlebar, window shadow and the background visible at its edges.
    public static string Fingerprint(Bitmap bitmap)
    {
        if (bitmap.Width != 516 || bitmap.Height != 327) return "unrecognized_dimensions";
        var rgb = new byte[455 * 230 * 3];
        int i = 0;
        for (int y = 70; y < 300; y++)
            for (int x = 30; x < 485; x++) {
                Color pixel = bitmap.GetPixel(x, y);
                rgb[i++] = pixel.R; rgb[i++] = pixel.G; rgb[i++] = pixel.B;
            }
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(rgb)).Replace("-", "").ToLowerInvariant();
    }

    public static bool ChooseYes(int processId, IntPtr verifiedWindow)
    {
        Bounds box;
        if (Find(processId) != verifiedWindow || !GetWindowRect(verifiedWindow, out box)
            || box.Right - box.Left != 516 || box.Bottom - box.Top != 327) return false;
        var yes = new Position { X = box.Left + 204, Y = box.Top + 280 };
        bool originallyTopmost = (GetWindowLong(verifiedWindow, -20) & 8) != 0;
        Position previous;
        if (!GetCursorPos(out previous)) return false;
        try {
            SetForegroundWindow(verifiedWindow);
            if (!originallyTopmost) SetWindowPos(verifiedWindow, new IntPtr(-1), 0, 0, 0, 0, 3);
            System.Threading.Thread.Sleep(300);
            if (GetAncestor(WindowFromPoint(yes), 2) != verifiedWindow || Find(processId) != verifiedWindow) return false;
            if (!SetCursorPos(yes.X, yes.Y)) return false;
            mouse_event(2, 0, 0, 0, UIntPtr.Zero);
            mouse_event(4, 0, 0, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(300);
            return true;
        } finally {
            SetCursorPos(previous.X, previous.Y);
            if (!originallyTopmost && Find(processId) == verifiedWindow)
                SetWindowPos(verifiedWindow, new IntPtr(-2), 0, 0, 0, 0, 3);
        }
    }
}
