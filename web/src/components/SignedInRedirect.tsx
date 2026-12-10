'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { api } from '@/lib/api';

/** Sends signed-in visitors straight to their workspace. */
export function SignedInRedirect() {
  const router = useRouter();
  useEffect(() => {
    api
      .me()
      .then(({ user }) => {
        if (user) router.replace('/app');
      })
      .catch(() => undefined);
  }, [router]);
  return null;
}
