using System.Text.Json;

namespace NaHook.Studio.Core;

/// <summary>Sharing the projects of this computer with others. Keeps what is on now for every project.</summary>
public sealed class ShareViewModel : ViewModel
{
    private readonly object _gate = new();
    private readonly Dictionary<string, ShareState> _shares = [];

    public ShareViewModel(INaHook hook) : base(hook)
    {
        hook.Event += OnEvent;
        // Sharing ends with the server.
        hook.StateChanged += state =>
        {
            if (state is not (ServerState.Restarting or ServerState.Failed)) return;
            lock (_gate) _shares.Clear();
            Notify();
        };
    }

    public string Root { get; private set; } = "";
    public ShareOptions? Options { get; private set; }
    public string Mode { get; set; } = "wifi";
    public string Address { get; set; } = "";
    public bool Busy { get; private set; }

    /// <summary>Cloudflare was chosen, but its program is not here yet.</summary>
    public bool NeedsTunnel => Mode == "cloudflare" && Options is { Tunnel: false };
    public bool CanStart => Options is not null && !Busy && !NeedsTunnel && (Mode != "address" || !string.IsNullOrWhiteSpace(Address));

    public ShareState? For(string root) { lock (_gate) return _shares.GetValueOrDefault(root); }

    /// <summary>Someone would be cut off if the app closed now.</summary>
    public bool AnyConnected { get { lock (_gate) return _shares.Values.Any(share => share.Clients.Count > 0); } }

    public async Task LoadAsync(string root)
    {
        (Root, Options, Busy) = (root, null, false);
        await TryAsync(async () =>
        {
            Options = await Hook.CallAsync<ShareOptions>("share.options", new { root }).ConfigureAwait(false);
            (Mode, Address) = (Options.Mode, Options.Address ?? "");
        }).ConfigureAwait(false);
    }

    public Task StartAsync() => CanStart ? ChangeAsync("share.start", new { root = Root, mode = Mode, address = Mode == "address" ? Address.Trim() : null }) : Task.CompletedTask;

    /// <summary>Everyone with the old code is cut off.</summary>
    public Task RenewAsync() => ChangeAsync("share.renew", new { root = Root });

    public Task StopAsync(string root) => WorkAsync(async () =>
    {
        await Hook.CallAsync<object?>("share.stop", new { root }).ConfigureAwait(false);
        Set(root, null);
    });

    /// <summary>Only after the user agreed.</summary>
    public Task InstallTunnelAsync() => WorkAsync(async () =>
    {
        await Hook.CallAsync<object?>("share.install").ConfigureAwait(false);
        Options = Options! with { Tunnel = true };
    });

    private Task ChangeAsync(string method, object args)
    {
        var root = Root;
        return WorkAsync(async () => Set(root, await Hook.CallAsync<ShareState?>(method, args).ConfigureAwait(false)));
    }

    private async Task WorkAsync(Func<Task> action)
    {
        if (Busy) return;
        Busy = true;
        Notify();
        await TryAsync(action).ConfigureAwait(false);
        Busy = false;
        Notify();
    }

    private void Set(string root, ShareState? share)
    {
        lock (_gate) { if (share is null) _shares.Remove(root); else _shares[root] = share; }
    }

    private void OnEvent(string name, JsonElement data)
    {
        if (name != "share.changed") return;
        var change = data.To<ShareChanged>();
        Set(change.Root, change.Share);
        if (change.Error is { } error) Problem = Problem.From(error);
        Notify();
    }
}
