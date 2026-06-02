import fs from 'fs'
import path from 'path'
import Gallery from './Gallery'

export const dynamic = 'force-dynamic'

// Temporary preview page for the Lottie files in /public/lottie
export default function LottiePreviewPage() {
  const dir = path.join(process.cwd(), 'public', 'lottie')
  let files: { name: string; size: number }[] = []
  try {
    files = fs.readdirSync(dir)
      .filter(f => f.toLowerCase().endsWith('.json'))
      .map(name => ({ name, size: fs.statSync(path.join(dir, name)).size }))
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch { /* dir missing */ }

  return <Gallery files={files} />
}
