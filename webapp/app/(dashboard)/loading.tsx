import PageLoader from '@/components/PageLoader'

/** Renders inside .db-main, so the sidebar and header stay put while the next page streams in. */
export default function Loading() {
  return <PageLoader />
}
