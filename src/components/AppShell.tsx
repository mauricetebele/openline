'use client'
import { AuthProvider, useAuth } from '@/context/AuthContext'
import { ThemeProvider } from '@/context/ThemeContext'
import { ChatDockProvider } from '@/context/ChatContext'
import { useRouter, usePathname } from 'next/navigation'
import { useEffect } from 'react'
import TopNav from './TopNav'
import ChatWidget from './ChatWidget'
import ActivityTracker from './ActivityTracker'

function AppShellInner({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const router = useRouter()
  const pathname = usePathname()

  // Scoped-role users are normally bounced to their home from internal pages.
  // Exception: CS Beta is open to Marketplace CS agents (primary OR secondary
  // role), so don't bounce a CS agent who is viewing /cs-beta.
  const isCsAgent = user?.role === 'MARKETPLACE_CS' || (user?.secondaryRoles ?? []).includes('MARKETPLACE_CS')
  const allowHere = !!pathname?.startsWith('/cs-beta') && isCsAgent && !pathname?.startsWith('/cs-beta/alerts')

  useEffect(() => {
    if (loading || allowHere) return
    if (user?.role === 'CLIENT') {
      router.replace('/client/inventory')
    } else if (user?.role === 'RESOLUTION_PROVIDER') {
      router.replace('/cases')
    } else if (user?.role === 'MARKETPLACE_CS') {
      router.replace('/cs-beta')
    }
  }, [user, loading, router, allowHere])

  if (!loading && !allowHere && (user?.role === 'CLIENT' || user?.role === 'RESOLUTION_PROVIDER' || user?.role === 'MARKETPLACE_CS')) return null

  return (
    <ChatDockProvider>
      <div className="flex flex-col min-h-screen min-w-0 overflow-x-hidden">
        <TopNav />
        <main className="flex-1 overflow-auto min-w-0 max-w-full">
          {children}
        </main>
        <ActivityTracker surface="web" />
        <ChatWidget />
      </div>
    </ChatDockProvider>
  )
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <AuthProvider>
        <AppShellInner>{children}</AppShellInner>
      </AuthProvider>
    </ThemeProvider>
  )
}
