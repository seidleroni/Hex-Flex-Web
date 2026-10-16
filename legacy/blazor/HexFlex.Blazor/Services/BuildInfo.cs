using System.Reflection;

namespace HexFlex.Blazor.Services;

public static class BuildInfo
{
    public static string BuildNumber { get; } = Read("BuildNumber") ?? "dev";
    public static string CommitSha { get; } = Read("CommitSha") ?? "local";
    public static bool IsDevBuild => BuildNumber == "dev" || CommitSha == "local";
    public static string ShortSha => CommitSha.Length >= 7 ? CommitSha[..7] : CommitSha;

    private static string? Read(string key) =>
        typeof(BuildInfo).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .FirstOrDefault(a => a.Key == key)?.Value;
}
