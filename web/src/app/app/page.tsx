import type { Metadata } from 'next';
import { Workspace } from '@/components/Workspace';

export const metadata: Metadata = {
  title: 'Your documents · Sourced',
};

export default function AppPage() {
  return <Workspace />;
}
