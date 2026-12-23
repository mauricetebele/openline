'use client'
import { AuthProvider, useAuth } from '@/context/AuthContext'
import { ThemeProvider } from '@/context/ThemeContext'
import { useRouter } from 'next/navigation'
import { useEffect } from 'react'
import { LogOut, Gavel, FlaskConical } from 'lucide-react'

function CustomerServiceHeader() {
  const { user, signOut } = useAuth()

  return (
    <header className="sticky top-0 z-30 bg-gradient-to-b from-amazon-dark to-[#1a1f2e] text-white shadow-lg overflow-x-hidden">
      <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 min-h-12 py-1.5 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 40" fill="none" className="h-7 w-auto shrink-0">
            <defs><linearGradient id="lg" x1="0" y1="1" x2="1" y2="0"><stop offset="0%" stopColor="#1B5EA6"/><stop offset="100%" stopColor="#C1342C"/></linearGradient></defs>
            <path d="M10 28 C20 34, 38 6, 50 12" stroke="url(#lg)" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
            <circle cx="9" cy="27.5" r="5.5" stroke="#1B5EA6" strokeWidth="2" fill="none"/><circle cx="9" cy="27.5" r="1.8" fill="#1B5EA6"/>
            <circle cx="50.5" cy="12" r="6" stroke="#C1342C" strokeWidth="2" fill="none"/><circle cx="50.5" cy="12" r="2" fill="#C1342C"/>
          </svg>
          <div className="flex flex-col leading-tight">
            <span className="text-white font-bold text-[13px] leading-none tracking-wide">OPEN LINE</span>
            <span className="text-[#C1342C] font-bold text-[10px] leading-none tracking-[0.15em]">MOBILITY</span>
          </div>
        </div>

        <div className="hidden sm:block w-px h-6 bg-white/10 shrink-0" />
        <span className="hidden sm:inline text-sm font-medium text-gray-300 truncate">Customer Service</span>

        {/* Cross-link back to the Resolution Center for multi-role users who also
            hold the Resolution Provider role. */}
        {(user?.role === 'RESOLUTION_PROVIDER' || (user?.secondaryRoles ?? []).includes('RESOLUTION_PROVIDER')) && (
          <a href="/cases" className="ml-1 sm:ml-2 flex items-center gap-1.5 text-xs font-medium text-gray-300 hover:text-white transition-colors min-h-[44px] sm:min-h-0 px-1">
            <Gavel size={13} /> <span className="hidden sm:inline">Resolution Center</span>
          </a>
        )}
        {/* CS Beta is available to all Marketplace CS agents. */}
        <a href="/cs-beta" className="ml-1 sm:ml-2 flex items-center gap-1.5 text-xs font-medium text-gray-300 hover:text-white transition-colors min-h-[44px] sm:min-h-0 px-1 shrink-0">
          <FlaskConical size={13} /> CS Beta
        </a>

        <div className="flex-1 min-w-0" />

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-full bg-gradient-to-br from-indigo-400 to-indigo-600 flex items-center justify-center text-xs font-bold text-white uppercase shrink-0 shadow-sm">
              {user?.email?.[0] ?? '?'}
            </div>
            <span className="text-xs text-gray-300 max-w-[140px] truncate hidden sm:block">
              {user?.name ?? user?.email?.split('@')[0]}
            </span>
          </div>
          <button onClick={signOut} className="flex items-center justify-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0" aria-label="Sign out">
            <LogOut size={13} />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </div>
    </header>
  )
}

function CustomerServiceShellInner({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const router = useRouter()

  // CS area is open to users with MARKETPLACE_CS as a primary OR secondary role.
  const isCsAgent = !!user && (user.role === 'MARKETPLACE_CS' || (user.secondaryRoles ?? []).includes('MARKETPLACE_CS'))

  useEffect(() => {
    if (!loading && user && !isCsAgent) {
      router.replace('/inventory')
    }
  }, [user, loading, router, isCsAgent])

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-sm text-gray-500">Loading...</p>
      </div>
    )
  }

  if (!user || !isCsAgent) return null

  return (
    <div className="flex flex-col min-h-screen min-w-0 overflow-x-hidden">
      <CustomerServiceHeader />
      <main className="flex-1 overflow-auto min-w-0 max-w-full">{children}</main>
    </div>
  )
}

export default function CustomerServiceShell({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <AuthProvider>
        <CustomerServiceShellInner>{children}</CustomerServiceShellInner>
      </AuthProvider>
    </ThemeProvider>
  )
}
