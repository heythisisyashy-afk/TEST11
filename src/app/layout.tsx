import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'RestroOS',
  description:
    'Complete Restaurant Management Ecosystem - QR Ordering, POS, KDS, Inventory, CRM & Multi-branch Management',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans">{children}</body>
    </html>
  )
}
