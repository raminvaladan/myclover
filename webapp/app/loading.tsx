import PageLoader from '@/components/PageLoader'

/** Root fallback: the landing page, /verify, /suspended — anything without a nearer loading.tsx. */
export default function Loading() {
  return <PageLoader minHeight="100vh" />
}
