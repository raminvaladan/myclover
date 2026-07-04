using Clover.Core.Config;
using Clover.Core.Data;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Clover.Core.DependencyInjection;

public static class CoreServiceCollectionExtensions
{
    /// <summary>Registers Clover configuration, the Npgsql data source, and the <see cref="Db"/> accessor.</summary>
    public static IServiceCollection AddCloverCore(this IServiceCollection services, IConfiguration config)
    {
        services.AddOptions<CloverOptions>()
            .Bind(config.GetSection(CloverOptions.SectionName));

        services.AddSingleton<NpgsqlDataSource>(sp =>
        {
            var opts = sp.GetRequiredService<IOptions<CloverOptions>>().Value;
            if (string.IsNullOrWhiteSpace(opts.Database.ConnectionString))
                throw new InvalidOperationException(
                    "Clover:Database:ConnectionString is not configured. " +
                    "Set it in appsettings.Development.json (gitignored) or the environment.");
            return NpgsqlDataSource.Create(opts.Database.ConnectionString);
        });

        services.AddSingleton<Db>();
        return services;
    }
}
