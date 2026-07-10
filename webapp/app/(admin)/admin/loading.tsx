import PageLoader from '@/components/PageLoader'

/** Renders inside .adm-main. Admin pages are force-dynamic, so this is the panel's usual transition. */
export default function Loading() {
  return <PageLoader minHeight="70vh" />
}
