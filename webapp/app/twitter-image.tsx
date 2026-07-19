// Twitter/X card = the same branded OG card. Route/metadata config must be literals
// Next can parse statically (route-segment config like `runtime` can't be
// re-exported at all), so declare them inline here and reuse only the render
// function from opengraph-image — one source of truth for the actual image.
import OgImage from './opengraph-image'

export const runtime = 'nodejs'
export const alt = 'MY CLOVER — host provably-fair, on-chain lotteries and win instant crypto prizes.'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

export default OgImage
