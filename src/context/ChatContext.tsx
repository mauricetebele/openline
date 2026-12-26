'use client'
/**
 * Shared state for the docked Team Chat. The chat lives as a button in the TopNav
 * (see TopNav) and opens a panel on demand (see ChatWidget). This context lets the
 * two talk: the panel reports unread + "pop" (a new message just arrived) so the
 * nav button can badge/animate, and the nav button toggles the panel open/closed.
 */
import { createContext, useContext, useState, useCallback } from 'react'
import { useAuth } from './AuthContext'

interface ChatDock {
  isInternal: boolean
  open: boolean
  setOpen: (v: boolean) => void
  toggle: () => void
  unread: number
  setUnread: (n: number) => void
  pop: number          // increments whenever a new incoming message lands
  bumpPop: () => void
}

const noop = () => {}
const ChatDockContext = createContext<ChatDock>({
  isInternal: false, open: false, setOpen: noop, toggle: noop, unread: 0, setUnread: noop, pop: 0, bumpPop: noop,
})

export const useChatDock = () => useContext(ChatDockContext)

export function ChatDockProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  const isInternal = !!user && (user.role === 'ADMIN' || user.role === 'EMPLOYEE'
    || (user.secondaryRoles ?? []).some(r => r === 'ADMIN' || r === 'EMPLOYEE'))

  const [open, setOpen] = useState(false)
  const [unread, setUnread] = useState(0)
  const [pop, setPop] = useState(0)
  const toggle = useCallback(() => setOpen(o => !o), [])
  const bumpPop = useCallback(() => setPop(p => p + 1), [])

  return (
    <ChatDockContext.Provider value={{ isInternal, open, setOpen, toggle, unread, setUnread, pop, bumpPop }}>
      {children}
    </ChatDockContext.Provider>
  )
}
