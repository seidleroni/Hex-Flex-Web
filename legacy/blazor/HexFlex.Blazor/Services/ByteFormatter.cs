namespace HexFlex.Blazor.Services;

public static class ByteFormatter
{
    private static readonly string[] Units = { "Bytes", "KB", "MB", "GB", "TB" };

    /// <summary>
    /// Format a byte count as a human-readable size (e.g. "4.25 MB"). Matches the
    /// JS-side hexFlexCommon.formatBytes output, used in Statistics and SegmentPanel.
    /// </summary>
    public static string FormatBytes(long bytes)
    {
        if (bytes == 0) return "0 Bytes";
        int i = (int)Math.Floor(Math.Log(bytes) / Math.Log(1024));
        double value = bytes / Math.Pow(1024, i);
        return $"{value:F2} {Units[i]}";
    }
}
