// app/check-in/layout.tsx — keeps the owner's private check-in links out of search engines.
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Starr jobs check-in',
  robots: { index: false, follow: false },
};

export default function CheckInLayout({ children }: { children: React.ReactNode }) {
  return children;
}
