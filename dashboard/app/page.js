'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { onAuthChange } from '@/lib/supabase';

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    return onAuthChange((session) => {
      router.replace(session ? '/dashboard' : '/login');
    });
  }, [router]);
  return null;
}
