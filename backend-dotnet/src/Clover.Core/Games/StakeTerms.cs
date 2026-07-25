namespace Clover.Core.Games;

/// <summary>
/// What a staked match is worth, to the sun. Games Phase 5.
///
/// <para>This exists because the same four numbers are computed in two languages: here, for the snapshot
/// a player sees while they are still deciding whether to play on, and in
/// <c>public.settle_game_match</c>, which is what actually moves the coin. Two copies of an arithmetic
/// rule drift; a named one with its identities asserted in tests at least drifts loudly. <b>Where they
/// disagree the database wins</b> — it is the one holding the row lock and writing the ledger.</para>
///
/// <para>The one subtlety worth stating out loud is <see cref="TransferSun"/>. The winner is owed
/// <see cref="PayoutSun"/>, but only <see cref="TransferSun"/> ever moves on-chain, because half of what
/// they are owed is their own stake — which never left their wallet. A settlement that transferred the
/// whole payout would be sending them their own money and charging them a network fee for it.</para>
/// </summary>
public readonly record struct StakeTerms(long StakeSun, int RakeBps)
{
    /// <summary>Both stakes. Head-to-head only in v1, so it is always exactly two.</summary>
    public long PotSun => StakeSun * 2;

    /// <summary>
    /// The platform's cut of the pot. Integer division on purpose: the rounding remainder — at most one
    /// sun — stays with the player rather than the house. It is a trivial amount and still the right
    /// direction to round.
    /// </summary>
    public long RakeSun => PotSun * RakeBps / 10_000;

    /// <summary>What the winner is owed in total.</summary>
    public long PayoutSun => PotSun - RakeSun;

    /// <summary>
    /// What actually has to move: the loser's stake, less the rake that stays behind in the escrow
    /// wallet. Always positive while <c>rake_bps</c> is capped at 2000 by the registry's CHECK
    /// constraint (the rake is then at most 40% of a single stake), which is why nothing downstream has
    /// to handle a negative transfer — only a nonsensically small stake could produce one, and the
    /// minimum stake exists to stop that.
    /// </summary>
    public long TransferSun => StakeSun - RakeSun;
}
