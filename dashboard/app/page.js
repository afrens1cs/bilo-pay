'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { auth } from '@/lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    return onAuthStateChanged(auth, (user) => {
      router.replace(user ? '/dashboard' : '/login');
    });
  }, [router]);
  return null;
}
