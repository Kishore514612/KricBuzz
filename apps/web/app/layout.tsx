import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Krikbuzz Live',
  description: 'A live cricket match centre for every fan.',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/krikbuzz-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/krikbuzz-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: '/icons/krikbuzz-192.png',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Krikbuzz Live',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

