import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { rolesFromCookieValues } from '@/lib/cs-beta/access'
import MobileChat from './MobileChat'

export const dynamic = 'force-dynamic'

// Team Chat is internal-only (ADMIN / EMPLOYEE, primary or secondary role) —
// same gate as the desktop ChatWidget. Non-internal users are sent back to /m.
export default function MobileChatPage() {
  const cookieStore = cookies()
  const role = cookieStore.get('__role')?.value
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, role)
  if (!roles.some(r => r === 'ADMIN' || r === 'EMPLOYEE')) redirect('/m')
  return <MobileChat />
}
