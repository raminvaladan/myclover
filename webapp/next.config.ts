import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {
  experimental: {
    serverActions: {
      // The admin "Upload avatar" action sends the image via a Server Action (FormData).
      // Next's default Server Action body limit is 1 MB, but the avatar modal allows up to
      // 2 MB — raise the ceiling (with multipart headroom) so 2 MB images aren't rejected (413).
      bodySizeLimit: "4mb",
    },
  },
};

export default withNextIntl(nextConfig);
