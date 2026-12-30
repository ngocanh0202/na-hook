using NaHook.Studio.Core;

namespace NaHook.Studio.Core.Tests;

public class ShareViewModelTests
{
    private static ShareState On(params string[] clients) => new("wifi", 42001, "nahook1-a", clients);
    private static FakeHook Hook(bool tunnel = false) => new FakeHook().On("share.options", _ => new ShareOptions("wifi", null, 42001, tunnel, "https://x"))
        .On("share.start", _ => On()).On("share.stop", _ => null).On("share.renew", _ => On() with { Code = "nahook1-b" }).On("share.install", _ => null);

    [Fact]
    public async Task Starting_shows_the_code_and_events_show_who_is_connected()
    {
        var hook = Hook();
        var share = new ShareViewModel(hook);
        await share.LoadAsync("a");
        await share.StartAsync();
        Assert.Equal("nahook1-a", share.For("a")!.Code);
        Assert.Equal((null, false), (share.For("b"), share.AnyConnected));
        hook.Raise("share.changed", new ShareChanged("a", On("Lan"), null));
        Assert.True(share.AnyConnected);
        await share.RenewAsync();
        Assert.Equal("nahook1-b", share.For("a")!.Code);
        await share.StopAsync("a");
        Assert.Null(share.For("a"));
    }

    [Fact]
    public async Task Cloudflare_waits_for_its_program_and_an_address_must_be_filled_in()
    {
        var hook = Hook();
        var share = new ShareViewModel(hook);
        await share.LoadAsync("a");
        share.Mode = "cloudflare";
        await share.StartAsync();
        Assert.Equal((true, 0, 0), (share.NeedsTunnel, hook.Count("share.start"), hook.Count("share.install")));
        await share.InstallTunnelAsync();
        Assert.True(share.CanStart);
        share.Mode = "address";
        Assert.False(share.CanStart);
        share.Address = " https://me.ngrok.app ";
        await share.StartAsync();
        Assert.Equal("https://me.ngrok.app", hook.Last("share.start").GetProperty("address").GetString());
    }

    [Fact]
    public async Task A_lost_tunnel_says_so_and_a_restarted_server_shares_nothing()
    {
        var hook = Hook();
        var share = new ShareViewModel(hook);
        await share.LoadAsync("a");
        await share.StartAsync();
        hook.Raise("share.changed", new ShareChanged("a", null, new("TUNNEL_LOST", "x", null)));
        Assert.Equal((null, "TUNNEL_LOST"), (share.For("a"), share.Problem!.Code));
        await share.StartAsync();
        Assert.Null(share.Problem);
        hook.Raise(ServerState.Restarting);
        Assert.Null(share.For("a"));
    }
}
