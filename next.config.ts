import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ['https://adex-card.netlify.app', 'https://card.adex-store.com', '10.1.10.83'],
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'fqdonqlxygaxmfnyjhvh.supabase.co',
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
