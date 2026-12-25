import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { rolesFromCookieValues } from '@/lib/cs-beta/access'
import AppShell from '@/components/AppShell'
import ActivityLogViewer from '@/components/ActivityLogViewer'

export const dynamic = 'force-dynamic'

// Admin-only monitor of what every user is accessing across web + mobile.
export default function ActivityPage() {
  const cookieStore = cookies()
  const role = cookieStore.get('__role')?.value
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, role)
  if (!roles.includes('ADMIN')) redirect('/')

  return (
    <AppShell>
      <div className="h-screen flex flex-col">
        <div className="px-6 py-4 border-b bg-white shrink-0">
          <h1 className="text-xl font-semibold">User Activity</h1>
          <p className="text-gray-500 text-sm mt-0.5">See what each user is accessing across the site and mobile, live.</p>
        </div>
        <div className="flex-1 overflow-hidden">
          <ActivityLogViewer />
        </div>
      </div>
    </AppShell>
  )
}
