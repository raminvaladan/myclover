// The canonical public origin of MY CLOVER. Kept in one place so metadata, robots,
// sitemap and OG all point at production no matter which environment built the
// bundle (a testnet/preview build must still emit production canonical URLs — the
// pages it describes are the same public pages). Not env-derived on purpose: the
// SEO surface is defined by the live domain, not by NEXT_PUBLIC_API_URL.
export const SITE_URL = 'https://myclover.win'
