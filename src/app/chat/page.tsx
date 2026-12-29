import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { rolesFromCookieValues } from '@/lib/cs-beta/access'
import MobileChat from '@/app/m/chat/MobileChat'

export const dynamic = 'force-dynamic'

// Full-screen, standalone Team Chat — opened in its own tab from the docked
// widget's "Expand" button. Reuses the complete chat engine (conversations,
// groups, search, history, reactions, edit/unsend, nudge, files). Internal-only
// (ADMIN / EMPLOYEE), same gate as the dock + mobile chat.
export default function FullChatPage() {
  const cookieStore = cookies()
  const role = cookieStore.get('__role')?.value
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, role)
  if (!roles.some(r => r === 'ADMIN' || r === 'EMPLOYEE')) redirect('/')
  return (
    <div className="bg-gray-100 dark:bg-gray-950">
      <MobileChat backHref="/" wide />
    </div>
  )
}
