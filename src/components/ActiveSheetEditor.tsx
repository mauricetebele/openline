'use client'

// Active Sheets now uses the Univer spreadsheet engine (Excel-like: formulas,
// formatting, fonts, xlsx, etc.). Univer is a browser-only canvas app, so it is
// loaded with ssr disabled. The previous hand-rolled grid lives in git history.
import dynamic from 'next/dynamic'
import { Loader2 } from 'lucide-react'

const UniverSheetEditor = dynamic(() => import('./UniverSheetEditor'), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center gap-2 text-gray-500 py-20">
      <Loader2 className="h-5 w-5 animate-spin" /> Loading spreadsheet…
    </div>
  ),
})

export default function ActiveSheetEditor({ sheetId }: { sheetId: string }) {
  return <UniverSheetEditor sheetId={sheetId} />
}
