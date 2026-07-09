import fs from 'fs'
import path from 'path'
import Gallery, { AssetGroup } from './Gallery'

export const dynamic = 'force-dynamic'

// Asset folders scanned for the preview. Add a new entry here to surface
// another /public folder — grouping, search and copy-path are all automatic.
const SOURCES: { key: string; label: string; dir: string; urlBase: string; kind: 'lottie' | 'image'; exts: string[] }[] = [
  { key: 'lottie', label: 'Animations', dir: 'lottie', urlBase: '/lottie', kind: 'lottie', exts: ['.json'] },
  { key: 'icons', label: 'Icons', dir: 'icons', urlBase: '/icons', kind: 'image', exts: ['.png', '.svg', '.webp', '.gif', '.jpg', '.jpeg'] },
]

// Preview page listing every Lottie animation and icon in /public, with paths.
export default function LottiePreviewPage() {
  const groups: AssetGroup[] = SOURCES.map(src => {
    const abs = path.join(process.cwd(), 'public', src.dir)
    let items: AssetGroup['items'] = []
    try {
      items = fs.readdirSync(abs)
        .filter(f => src.exts.includes(path.extname(f).toLowerCase()))
        .map(name => ({ name, path: `${src.urlBase}/${name}`, size: fs.statSync(path.join(abs, name)).size }))
        .sort((a, b) => a.name.localeCompare(b.name))
    } catch { /* dir missing */ }
    return { key: src.key, label: src.label, dir: src.urlBase, kind: src.kind, items }
  })

  return <Gallery groups={groups} />
}
