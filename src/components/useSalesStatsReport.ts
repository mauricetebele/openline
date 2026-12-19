'use client'

/**
 * Shared Sales Statistics state: filters, fetch, sort, pagination, export.
 * Desktop /sales-stats and mobile /m/sales-stats both use this so the numbers
 * and controls stay in lockstep with GET /api/sales-stats.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'

export interface StatsRow {
  sku: string
  title: string
  channel: string
  unitsSold: number
  revenue: number
  cogs: number
  commission: number
  shipping: number
  costCodes: number
  profit: number
  margin: number
}

export interface Summary {
  revenue: number
  unitsSold: number
  cogs: number
  commission: number
  shipping: number
  costCodes: number
  profit: number
}

export interface Customer {
  id: string
  companyName: string
}

export type SortKey = keyof StatsRow
export type SortDir = 'asc' | 'desc'

const EMPTY_SUMMARY: Summary = {
  revenue: 0, unitsSold: 0, cogs: 0, commission: 0, shipping: 0, costCodes: 0, profit: 0,
}

export const SALES_STATS_PAGE_SIZE = 50

export const SALES_STATS_COLUMNS: { key: SortKey; label: string; align: 'left' | 'right' | 'center' }[] = [
  { key: 'sku', label: 'SKU', align: 'left' },
  { key: 'title', label: 'Title', align: 'left' },
  { key: 'channel', label: 'Channel', align: 'left' },
  { key: 'unitsSold', label: 'Units Sold', align: 'right' },
  { key: 'revenue', label: 'Revenue', align: 'right' },
  { key: 'cogs', label: 'COGS', align: 'right' },
  { key: 'commission', label: 'Commission', align: 'right' },
  { key: 'shipping', label: 'Shipping', align: 'right' },
  { key: 'costCodes', label: 'Cost Codes', align: 'right' },
  { key: 'profit', label: 'Profit', align: 'right' },
  { key: 'margin', label: 'Margin %', align: 'right' },
]

export function salesStatsToday() {
  return new Date().toISOString().slice(0, 10)
}

export function useSalesStatsReport() {
  const today = salesStatsToday()
  const [startDate, setStartDate] = useState(today)
  const [endDate, setEndDate] = useState(today)
  const [channel, setChannel] = useState('all')
  const [customerId, setCustomerId] = useState('')
  const [skuInput, setSkuInput] = useState('')
  const [includeFba, setIncludeFba] = useState(false)

  const [rows, setRows] = useState<StatsRow[]>([])
  const [summary, setSummary] = useState<Summary>(EMPTY_SUMMARY)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('revenue')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [page, setPage] = useState(1)
  const pageSize = SALES_STATS_PAGE_SIZE
  const abortRef = useRef<AbortController | null>(null)

  const [customers, setCustomers] = useState<Customer[]>([])
  useEffect(() => {
    fetch('/api/wholesale/customers?active=true')
      .then((r) => r.ok ? r.json() : null)
      .then((d) => {
        if (d?.data) setCustomers(d.data.map((c: Customer) => ({ id: c.id, companyName: c.companyName })))
      })
      .catch(() => {})
  }, [])

  const customerDisabled = channel === 'amazon' || channel === 'backmarket'
  useEffect(() => { if (customerDisabled) setCustomerId('') }, [customerDisabled])

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir('desc')
    }
  }

  const sortedRows = useMemo(() => {
    const sorted = [...rows].sort((a, b) => {
      const av = a[sortKey]
      const bv = b[sortKey]
      if (typeof av === 'string' && typeof bv === 'string') {
        return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
      }
      return sortDir === 'asc' ? Number(av) - Number(bv) : Number(bv) - Number(av)
    })
    return sorted
  }, [rows, sortKey, sortDir])

  const pagedRows = useMemo(() => {
    return sortedRows.slice((page - 1) * pageSize, page * pageSize)
  }, [sortedRows, page, pageSize])

  const totalPages = Math.ceil(sortedRows.length / pageSize)

  const queryParams = useCallback(() => {
    const params = new URLSearchParams({ startDate, endDate })
    if (channel !== 'all') params.set('channel', channel)
    if (customerId) params.set('customerId', customerId)
    if (skuInput.trim()) params.set('sku', skuInput.trim())
    if (includeFba) params.set('includeFba', 'true')
    return params
  }, [startDate, endDate, channel, customerId, skuInput, includeFba])

  const fetchData = useCallback(async () => {
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/sales-stats?${queryParams()}`, { signal: ac.signal })
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { error?: string } | null
        throw new Error(body?.error || `Failed to load sales statistics (${res.status})`)
      }
      const data = await res.json()
      if (ac.signal.aborted) return
      setRows(data.rows ?? [])
      setSummary(data.summary ?? EMPTY_SUMMARY)
    } catch (err) {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return
      setRows([])
      setSummary(EMPTY_SUMMARY)
      setError(err instanceof Error ? err.message : 'Failed to load sales statistics')
    } finally {
      if (!ac.signal.aborted) setLoading(false)
    }
  }, [queryParams])

  useEffect(() => { fetchData() }, [fetchData])
  useEffect(() => () => { abortRef.current?.abort() }, [])

  function setQuickRange(daysBack: number) {
    const from = new Date()
    from.setDate(from.getDate() - daysBack)
    setStartDate(from.toISOString().slice(0, 10))
    setEndDate(today)
    setPage(1)
  }

  function handleReset() {
    setStartDate(today)
    setEndDate(today)
    setChannel('all')
    setCustomerId('')
    setSkuInput('')
    setIncludeFba(false)
    setPage(1)
  }

  function handleExport() {
    window.open(`/api/sales-stats/export?${queryParams()}`, '_blank')
  }

  return {
    today,
    startDate, setStartDate,
    endDate, setEndDate,
    channel, setChannel,
    customerId, setCustomerId,
    skuInput, setSkuInput,
    includeFba, setIncludeFba,
    rows, summary, loading, error, setError,
    sortKey, sortDir, toggleSort, setSortKey, setSortDir,
    page, setPage, pageSize,
    customers, customerDisabled,
    sortedRows, pagedRows, totalPages,
    fetchData, setQuickRange, handleReset, handleExport, queryParams,
  }
}
