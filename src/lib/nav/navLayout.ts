/**
 * Top nav layout overrides.
 *
 * A saved layout is a small JSON document that only references items from the
 * code-defined default nav (./navDefinition.ts) by id:
 *   - links by `href`
 *   - groups (dropdowns) by `id` — either a default group id ('group:…') or a
 *     group created in Settings ('custom:…').
 *
 * resolveNavLayout() merges a saved layout with the current definition:
 *   - saved ids that no longer exist in code are ignored;
 *   - links in code that the layout doesn't mention are inserted in their
 *     default place (inside their default group if it still exists, after
 *     their default predecessor when possible);
 *   - groups in code that are new since the layout was saved (not in
 *     `knownIds`) are inserted in their default row. Default groups the admin
 *     deliberately deleted (present in `knownIds`) stay deleted.
 *
 * With no saved layout, the default definition is rendered unchanged.
 */
import { z } from 'zod'
import {
  CUSTOM_GROUP_ICON,
  DEFAULT_NAV_ROWS,
  NAV_ROW_COUNT,
  isNavGroup,
  type NavAccess,
  type NavGroup,
  type NavLeaf,
  type NavTopItem,
} from './navDefinition'

// ─── Persisted shape ──────────────────────────────────────────────────────────

export const NAV_LAYOUT_VERSION = 1

const idSchema = z.string().min(1).max(300)

const savedLinkSchema = z.object({ type: z.literal('link'), id: idSchema })
const savedGroupSchema = z.object({
  type: z.literal('group'),
  id: idSchema,
  label: z.string().max(60),
  children: z.array(idSchema).max(200),
})
const savedNodeSchema = z.discriminatedUnion('type', [savedLinkSchema, savedGroupSchema])

export const navLayoutSchema = z.object({
  version: z.literal(NAV_LAYOUT_VERSION),
  rows: z.array(z.array(savedNodeSchema).max(200)).min(1).max(NAV_ROW_COUNT),
  /** Every id that existed in the code definition when this layout was saved. */
  knownIds: z.array(idSchema).max(1000),
})

export type SavedNavNode = z.infer<typeof savedNodeSchema>
export type NavLayout = z.infer<typeof navLayoutSchema>

export const CUSTOM_GROUP_PREFIX = 'custom:'

export function newCustomGroupId(): string {
  return `${CUSTOM_GROUP_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

// ─── Definition index ─────────────────────────────────────────────────────────

type LeafInfo = {
  leaf: NavLeaf
  row: number
  /** Default parent group id, or null for a top-level link. */
  parentId: string | null
  /** Default previous sibling id within the same container (for placement). */
  prevId: string | null
}
type GroupInfo = { group: NavGroup; row: number; prevId: string | null }

type NavIndex = {
  leaves: Map<string, LeafInfo>
  groups: Map<string, GroupInfo>
  /** Ids in default order (groups first-seen, then their children). */
  orderedIds: string[]
}

function topId(item: NavTopItem): string {
  return isNavGroup(item) ? item.id : item.href
}

function buildIndex(def: NavTopItem[][]): NavIndex {
  const leaves = new Map<string, LeafInfo>()
  const groups = new Map<string, GroupInfo>()
  const orderedIds: string[] = []
  def.forEach((row, r) => {
    let prevTop: string | null = null
    for (const item of row) {
      if (isNavGroup(item)) {
        groups.set(item.id, { group: item, row: r, prevId: prevTop })
        orderedIds.push(item.id)
        let prevChild: string | null = null
        for (const child of item.children) {
          leaves.set(child.href, {
            // Children inherit their default group's access rule.
            leaf: { ...child, requires: child.requires ?? item.requires },
            row: r,
            parentId: item.id,
            prevId: prevChild,
          })
          orderedIds.push(child.href)
          prevChild = child.href
        }
      } else {
        leaves.set(item.href, { leaf: item, row: r, parentId: null, prevId: prevTop })
        orderedIds.push(item.href)
      }
      prevTop = topId(item)
    }
  })
  return { leaves, groups, orderedIds }
}

/** All ids present in a definition (stored as `knownIds` when saving). */
export function allNavIds(def: NavTopItem[][] = DEFAULT_NAV_ROWS): string[] {
  return buildIndex(def).orderedIds
}

// ─── Resolve: saved layout + code definition → render tree ───────────────────

function insertAfter<T>(arr: T[], item: T, matchPrev: (x: T) => boolean, hasPrev: boolean) {
  if (hasPrev) {
    const idx = arr.findIndex(matchPrev)
    if (idx !== -1) {
      arr.splice(idx + 1, 0, item)
      return
    }
  }
  if (!hasPrev) {
    // Default first item in its container → put it first.
    arr.unshift(item)
    return
  }
  arr.push(item)
}

/**
 * Returns the nav tree to render. Pass `null` for the default structure.
 * Groups may be empty in the result (the editor shows them; TopNav hides them).
 */
export function resolveNavLayout(
  layout: NavLayout | null | undefined,
  def: NavTopItem[][] = DEFAULT_NAV_ROWS,
): NavTopItem[][] {
  const index = buildIndex(def)

  if (!layout) {
    // Default structure, with access rules inherited from default groups.
    return def.map(row => row.map(item => (isNavGroup(item)
      ? { ...item, children: item.children.map(c => index.leaves.get(c.href)!.leaf) }
      : index.leaves.get(item.href)!.leaf)))
  }

  const known = new Set(layout.knownIds)
  const placed = new Set<string>()
  const rows: NavTopItem[][] = Array.from({ length: Math.max(NAV_ROW_COUNT, 1) }, () => [])

  layout.rows.forEach((savedRow, r) => {
    const target = rows[Math.min(r, rows.length - 1)]
    for (const node of savedRow) {
      if (placed.has(node.id)) continue
      if (node.type === 'link') {
        const info = index.leaves.get(node.id)
        if (!info) continue // removed from code → ignore
        placed.add(node.id)
        target.push(info.leaf)
        continue
      }
      const defGroup = index.groups.get(node.id)?.group
      const isCustom = node.id.startsWith(CUSTOM_GROUP_PREFIX)
      if (!defGroup && !isCustom) continue // default group removed from code → ignore (its links get re-placed below)
      placed.add(node.id)
      const children: NavLeaf[] = []
      for (const childId of node.children) {
        const info = index.leaves.get(childId)
        if (!info || placed.has(childId)) continue
        placed.add(childId)
        children.push(info.leaf)
      }
      target.push({
        group: true,
        id: node.id,
        label: node.label.trim() || defGroup?.label || 'Untitled',
        icon: defGroup?.icon ?? CUSTOM_GROUP_ICON,
        requires: defGroup?.requires,
        children,
      })
    }
  })

  const findGroup = (id: string): NavGroup | undefined => {
    for (const row of rows) {
      for (const item of row) if (isNavGroup(item) && item.id === id) return item
    }
    return undefined
  }
  const rowContaining = (id: string | null): NavTopItem[] | undefined =>
    id ? rows.find(row => row.some(i => topId(i) === id)) : undefined

  // 1) Groups added to code after the layout was saved.
  const newGroups = new Set<string>()
  index.groups.forEach((info, id) => {
    if (placed.has(id) || known.has(id)) return
    placed.add(id)
    newGroups.add(id)
    const g: NavGroup = { ...info.group, children: [] }
    const row = rowContaining(info.prevId) ?? rows[info.row]
    insertAfter(row, g as NavTopItem, i => topId(i) === info.prevId, info.prevId !== null)
  })

  // A previously top-level link that is now a child of a newly introduced
  // group (e.g. /cs-beta moving under CS Beta → Inbox / Alerts) is pulled
  // into that group so saved layouts pick up the nested structure.
  newGroups.forEach(groupId => {
    const group = findGroup(groupId)
    const defGroup = index.groups.get(groupId)?.group
    if (!group || !defGroup) return
    for (const child of defGroup.children) {
      for (const row of rows) {
        const idx = row.findIndex(item => !isNavGroup(item) && item.href === child.href)
        if (idx === -1) continue
        const [leaf] = row.splice(idx, 1)
        if (!isNavGroup(leaf)) group.children.push(leaf)
        break
      }
    }
  })

  // 2) Links not placed anywhere (new in code, or their saved parent vanished).
  for (const id of index.orderedIds) {
    const info = index.leaves.get(id)
    if (!info || placed.has(id)) continue
    placed.add(id)
    const parent = info.parentId ? findGroup(info.parentId) : undefined
    if (parent) {
      insertAfter(parent.children, info.leaf, c => c.href === info.prevId, info.prevId !== null)
    } else if (info.parentId) {
      // Default group was deleted by the admin → top level at end of its default row.
      rows[info.row].push(info.leaf)
    } else {
      const row = rowContaining(info.prevId) ?? rows[info.row]
      insertAfter(row, info.leaf as NavTopItem, i => topId(i) === info.prevId, info.prevId !== null)
    }
  }

  // Drop newly-inserted code groups that ended up with nothing in them.
  return rows.map(row => row.filter(i => !(isNavGroup(i) && newGroups.has(i.id) && i.children.length === 0)))
}

// ─── Serialize: render tree → saved layout ───────────────────────────────────

export function layoutFromRows(rows: NavTopItem[][], def: NavTopItem[][] = DEFAULT_NAV_ROWS): NavLayout {
  return {
    version: NAV_LAYOUT_VERSION,
    rows: rows.map(row => row.map((item): SavedNavNode => (isNavGroup(item)
      ? { type: 'group', id: item.id, label: item.label, children: item.children.map(c => c.href) }
      : { type: 'link', id: item.href }))),
    knownIds: allNavIds(def),
  }
}

/** Structural equality of two trees (ignores knownIds / icons). */
export function sameNavStructure(a: NavTopItem[][], b: NavTopItem[][]): boolean {
  return JSON.stringify(layoutFromRows(a).rows) === JSON.stringify(layoutFromRows(b).rows)
}

/** Parses an unknown value into a NavLayout, or null if invalid/missing. */
export function parseNavLayout(value: unknown): NavLayout | null {
  const parsed = navLayoutSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

// ─── Access filtering ─────────────────────────────────────────────────────────

export type NavUser = {
  role?: string | null
  canAccessOli?: boolean
  canAccessMail?: boolean
} | null | undefined

function allowed(rule: NavAccess | undefined, user: NavUser): boolean {
  switch (rule) {
    case undefined: return true
    case 'oli': return !!user?.canAccessOli
    case 'mail': return !!(user?.canAccessMail || user?.role === 'ADMIN')
    case 'admin': return user?.role === 'ADMIN'
    case 'notEmployee': return user?.role !== 'EMPLOYEE'
  }
}

/** Removes items the user can't see, and groups left empty. */
export function filterNavForUser(rows: NavTopItem[][], user: NavUser): NavTopItem[][] {
  return rows.map(row => row.flatMap((item): NavTopItem[] => {
    if (!allowed(item.requires, user)) return []
    if (!isNavGroup(item)) return [item]
    const children = item.children.filter(c => allowed(c.requires, user))
    return children.length ? [{ ...item, children }] : []
  }))
}
