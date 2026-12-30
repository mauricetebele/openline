/**
 * Top nav layout overrides.
 *
 * A saved layout is a small JSON document that only references items from the
 * code-defined default nav (./navDefinition.ts) by id:
 *   - links by `href`
 *   - groups and subgroups by `id` — either a default id ('group:…') or a
 *     group created in Settings ('custom:…').
 *
 * resolveNavLayout() merges a saved layout with the current definition:
 *   - saved ids that no longer exist in code are ignored;
 *   - links in code that the layout doesn't mention are inserted in their
 *     default place (inside their default group or subgroup if it still
 *     exists, after their default predecessor when possible);
 *   - groups in code that are new since the layout was saved (not in
 *     `knownIds`) are inserted in their default row. Default groups the admin
 *     deliberately deleted (present in `knownIds`) stay deleted.
 *
 * Version 1 layouts (flat groups of link ids) still parse. On resolve they
 * keep custom dropdowns and then place every remaining page into the current
 * default group or subgroup, so a saved v1 layout picks up the nested
 * structure without a crash. Saving from Top Nav Management writes version 2.
 *
 * With no saved layout, the default definition is rendered unchanged.
 */
import { z } from 'zod'
import {
  CUSTOM_GROUP_ICON,
  DEFAULT_NAV_ROWS,
  NAV_ROW_COUNT,
  isNavGroup,
  isNavLeaf,
  isNavSubgroup,
  navLeavesOf,
  navNodeId,
  type NavAccess,
  type NavGroup,
  type NavGroupChild,
  type NavLeaf,
  type NavSubgroup,
  type NavTopItem,
} from './navDefinition'

// ─── Persisted shape ──────────────────────────────────────────────────────────

export const NAV_LAYOUT_VERSION = 2
export const NAV_LAYOUT_VERSION_V1 = 1

const idSchema = z.string().min(1).max(300)

const savedLinkSchema = z.object({ type: z.literal('link'), id: idSchema })
const savedSubgroupSchema = z.object({
  type: z.literal('subgroup'),
  id: idSchema,
  label: z.string().max(60),
  children: z.array(idSchema).max(200),
})
const savedGroupChildSchema = z.union([idSchema, savedLinkSchema, savedSubgroupSchema])
const savedGroupSchema = z.object({
  type: z.literal('group'),
  id: idSchema,
  label: z.string().max(60),
  children: z.array(savedGroupChildSchema).max(200),
})
const savedNodeSchema = z.discriminatedUnion('type', [savedLinkSchema, savedGroupSchema])

const savedGroupSchemaV1 = z.object({
  type: z.literal('group'),
  id: idSchema,
  label: z.string().max(60),
  children: z.array(idSchema).max(200),
})
const savedNodeSchemaV1 = z.discriminatedUnion('type', [savedLinkSchema, savedGroupSchemaV1])

const navLayoutSchemaV1 = z.object({
  version: z.literal(NAV_LAYOUT_VERSION_V1),
  rows: z.array(z.array(savedNodeSchemaV1).max(200)).min(1).max(NAV_ROW_COUNT),
  knownIds: z.array(idSchema).max(1000),
})

const navLayoutSchemaV2 = z.object({
  version: z.literal(NAV_LAYOUT_VERSION),
  rows: z.array(z.array(savedNodeSchema).max(200)).min(1).max(NAV_ROW_COUNT),
  knownIds: z.array(idSchema).max(1000),
})

export const navLayoutSchema = z.union([navLayoutSchemaV1, navLayoutSchemaV2])

export type SavedNavNode = z.infer<typeof savedNodeSchema>
export type SavedNavGroupChild = z.infer<typeof savedGroupChildSchema>
export type NavLayout = z.infer<typeof navLayoutSchemaV2>
export type NavLayoutV1 = z.infer<typeof navLayoutSchemaV1>
export type AnyNavLayout = NavLayout | NavLayoutV1

export const CUSTOM_GROUP_PREFIX = 'custom:'

export function newCustomGroupId(): string {
  return `${CUSTOM_GROUP_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

export function isCustomGroupId(id: string): boolean {
  return id.startsWith(CUSTOM_GROUP_PREFIX)
}

// ─── Definition index ─────────────────────────────────────────────────────────

type LeafInfo = {
  leaf: NavLeaf
  row: number
  /** Default parent group or subgroup id, or null for a top-level link. */
  parentId: string | null
  /** Default previous sibling id within the same container (for placement). */
  prevId: string | null
}
type GroupInfo = { group: NavGroup; row: number; prevId: string | null }
type SubgroupInfo = { subgroup: NavSubgroup; parentId: string; row: number; prevId: string | null }

type NavIndex = {
  leaves: Map<string, LeafInfo>
  groups: Map<string, GroupInfo>
  subgroups: Map<string, SubgroupInfo>
  /** Ids in default order (groups first-seen, then their children). */
  orderedIds: string[]
}

function inheritLeaf(child: NavLeaf, parentRule: NavAccess | undefined): NavLeaf {
  return { ...child, requires: child.requires ?? parentRule }
}

function inheritSubgroup(sub: NavSubgroup, parentRule: NavAccess | undefined): NavSubgroup {
  const rule = sub.requires ?? parentRule
  return {
    ...sub,
    requires: rule,
    children: sub.children.map(c => inheritLeaf(c, rule)),
  }
}

function inheritGroup(group: NavGroup): NavGroup {
  return {
    ...group,
    children: group.children.map(child => (
      isNavSubgroup(child) ? inheritSubgroup(child, group.requires) : inheritLeaf(child, group.requires)
    )),
  }
}

function buildIndex(def: NavTopItem[][]): NavIndex {
  const leaves = new Map<string, LeafInfo>()
  const groups = new Map<string, GroupInfo>()
  const subgroups = new Map<string, SubgroupInfo>()
  const orderedIds: string[] = []
  def.forEach((row, r) => {
    let prevTop: string | null = null
    for (const item of row) {
      if (isNavGroup(item)) {
        const inherited = inheritGroup(item)
        groups.set(item.id, { group: inherited, row: r, prevId: prevTop })
        orderedIds.push(item.id)
        let prevChild: string | null = null
        for (const child of inherited.children) {
          if (isNavSubgroup(child)) {
            subgroups.set(child.id, { subgroup: child, parentId: item.id, row: r, prevId: prevChild })
            orderedIds.push(child.id)
            let prevLeaf: string | null = null
            for (const leaf of child.children) {
              leaves.set(leaf.href, {
                leaf,
                row: r,
                parentId: child.id,
                prevId: prevLeaf,
              })
              orderedIds.push(leaf.href)
              prevLeaf = leaf.href
            }
            prevChild = child.id
          } else {
            leaves.set(child.href, {
              leaf: child,
              row: r,
              parentId: item.id,
              prevId: prevChild,
            })
            orderedIds.push(child.href)
            prevChild = child.href
          }
        }
      } else if (isNavLeaf(item)) {
        leaves.set(item.href, { leaf: item, row: r, parentId: null, prevId: prevTop })
        orderedIds.push(item.href)
      }
      prevTop = navNodeId(item)
    }
  })
  return { leaves, groups, subgroups, orderedIds }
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
    arr.unshift(item)
    return
  }
  arr.push(item)
}

function childId(child: SavedNavGroupChild): string {
  return typeof child === 'string' ? child : child.id
}

/** Old default labels that should follow a renamed default group. */
const RENAMED_DEFAULT_GROUP_LABELS: Record<string, string> = {
  'group:fulfillment': 'Fulfillment',
}

function migratedGroupLabel(id: string, savedLabel: string, defLabel: string | undefined): string {
  const trimmed = savedLabel.trim()
  if (defLabel && RENAMED_DEFAULT_GROUP_LABELS[id] === trimmed) return defLabel
  return trimmed || defLabel || 'Untitled'
}

function cloneDefaultRow(row: NavTopItem[], index: NavIndex): NavTopItem[] {
  return row.map(item => {
    if (isNavGroup(item)) return index.groups.get(item.id)!.group
    return index.leaves.get((item as NavLeaf).href)!.leaf
  })
}

function findGroup(rows: NavTopItem[][], id: string): NavGroup | undefined {
  for (const row of rows) {
    for (const item of row) if (isNavGroup(item) && item.id === id) return item
  }
  return undefined
}

function findSubgroup(rows: NavTopItem[][], id: string): { group: NavGroup; subgroup: NavSubgroup } | undefined {
  for (const row of rows) {
    for (const item of row) {
      if (!isNavGroup(item)) continue
      for (const child of item.children) {
        if (isNavSubgroup(child) && child.id === id) return { group: item, subgroup: child }
      }
    }
  }
  return undefined
}

function rowContaining(rows: NavTopItem[][], id: string | null): NavTopItem[] | undefined {
  return id ? rows.find(row => row.some(i => navNodeId(i) === id)) : undefined
}

function pullTopLevelLeaf(rows: NavTopItem[][], href: string): NavLeaf | undefined {
  for (const row of rows) {
    const idx = row.findIndex(item => isNavLeaf(item) && item.href === href)
    if (idx === -1) continue
    const [leaf] = row.splice(idx, 1)
    if (isNavLeaf(leaf)) return leaf
  }
  return undefined
}

function placeLeaf(
  rows: NavTopItem[][],
  info: LeafInfo,
  index: NavIndex,
): void {
  if (info.parentId) {
    const subgroupHit = findSubgroup(rows, info.parentId)
    if (subgroupHit) {
      insertAfter(subgroupHit.subgroup.children, info.leaf, c => c.href === info.prevId, info.prevId !== null)
      return
    }
    const parent = findGroup(rows, info.parentId)
    if (parent) {
      insertAfter(parent.children, info.leaf, c => navNodeId(c) === info.prevId, info.prevId !== null)
      return
    }
    // Default parent was deleted by the admin → top level at end of its default row.
    rows[info.row].push(info.leaf)
    return
  }
  const row = rowContaining(rows, info.prevId) ?? rows[info.row]
  insertAfter(row, info.leaf as NavTopItem, i => navNodeId(i) === info.prevId, info.prevId !== null)
  void index
}

/**
 * Version 1 layouts stored a flat tree. After placing that tree, move every
 * page that is not inside a custom dropdown into its current default parent
 * so the nested default structure appears. Custom dropdowns keep their pages.
 */
function rehomeV1Leaves(rows: NavTopItem[][], index: NavIndex, placed: Set<string>) {
  const customHeld = new Set<string>()
  for (const row of rows) {
    for (const item of row) {
      if (isNavGroup(item) && isCustomGroupId(item.id)) {
        for (const leaf of navLeavesOf(item)) customHeld.add(leaf.href)
      }
    }
  }

  // Strip non-custom containers down to empty shells; pages are re-placed below.
  // Keep subgroup shells so nested defaults can be filled.
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) {
      const item = row[i]
      if (isNavGroup(item) && !isCustomGroupId(item.id)) {
        row[i] = {
          ...item,
          children: item.children.flatMap((child): NavGroupChild[] => (
            isNavSubgroup(child) ? [{ ...child, children: [] }] : []
          )),
        }
      }
    }
  }
  // Drop non-custom top-level links; they get re-placed into the current default.
  for (let r = 0; r < rows.length; r++) {
    rows[r] = rows[r].filter(item => !isNavLeaf(item) || customHeld.has(item.href))
  }

  for (const id of index.orderedIds) {
    const info = index.leaves.get(id)
    if (!info) continue
    if (customHeld.has(id)) continue
    placed.add(id)
    placeLeaf(rows, info, index)
  }
}

/**
 * Returns the nav tree to render. Pass `null` for the default structure.
 * Groups may be empty in the result (the editor shows them; TopNav hides them).
 */
export function resolveNavLayout(
  layout: AnyNavLayout | null | undefined,
  def: NavTopItem[][] = DEFAULT_NAV_ROWS,
): NavTopItem[][] {
  const index = buildIndex(def)

  if (!layout) {
    return def.map(row => cloneDefaultRow(row, index))
  }

  const isV1 = layout.version === NAV_LAYOUT_VERSION_V1
  const saved = normalizeLayout(layout)
  const known = new Set(saved.knownIds)
  const placed = new Set<string>()
  const rows: NavTopItem[][] = Array.from({ length: Math.max(NAV_ROW_COUNT, 1) }, () => [])

  saved.rows.forEach((savedRow, r) => {
    const target = rows[Math.min(r, rows.length - 1)]
    for (const node of savedRow) {
      if (placed.has(node.id)) continue
      if (node.type === 'link') {
        const info = index.leaves.get(node.id)
        if (!info) continue
        placed.add(node.id)
        target.push(info.leaf)
        continue
      }
      const defGroup = index.groups.get(node.id)?.group
      const isCustom = isCustomGroupId(node.id)
      if (!defGroup && !isCustom) continue
      placed.add(node.id)
      const children: NavGroupChild[] = []
      for (const raw of node.children) {
        if (typeof raw === 'string' || raw.type === 'link') {
          const childIdValue = childId(raw)
          const info = index.leaves.get(childIdValue)
          if (!info || placed.has(childIdValue)) continue
          placed.add(childIdValue)
          children.push(info.leaf)
          continue
        }
        if (raw.type === 'subgroup') {
          if (placed.has(raw.id)) continue
          const defSub = index.subgroups.get(raw.id)?.subgroup
          const customSub = isCustomGroupId(raw.id)
          if (!defSub && !customSub) continue
          placed.add(raw.id)
          const subChildren: NavLeaf[] = []
          for (const leafId of raw.children) {
            const info = index.leaves.get(leafId)
            if (!info || placed.has(leafId)) continue
            placed.add(leafId)
            subChildren.push(info.leaf)
          }
          children.push({
            subgroup: true,
            id: raw.id,
            label: raw.label.trim() || defSub?.label || 'Untitled',
            icon: defSub?.icon ?? CUSTOM_GROUP_ICON,
            requires: defSub?.requires,
            children: subChildren,
          })
        }
      }
      target.push({
        group: true,
        id: node.id,
        label: migratedGroupLabel(node.id, node.label, defGroup?.label),
        icon: defGroup?.icon ?? CUSTOM_GROUP_ICON,
        requires: defGroup?.requires,
        children,
      })
    }
  })

  // 1) Groups added to code after the layout was saved.
  const newGroups = new Set<string>()
  index.groups.forEach((info, id) => {
    if (placed.has(id) || known.has(id)) return
    placed.add(id)
    newGroups.add(id)
    const g: NavGroup = { ...info.group, children: [] }
    const row = rowContaining(rows, info.prevId) ?? rows[info.row]
    insertAfter(row, g as NavTopItem, i => navNodeId(i) === info.prevId, info.prevId !== null)
  })

  // 1b) Subgroups added to code after the layout was saved.
  const newSubgroups = new Set<string>()
  index.subgroups.forEach((info, id) => {
    if (findSubgroup(rows, id)) return
    // Version 1 layouts never stored subgroups. An id that used to be a
    // top-level group (Wholesale, Vendors, MAXIMUS) is in knownIds, but the
    // nested subgroup is still new and must be created.
    if (!isV1 && (placed.has(id) || known.has(id))) return
    const parent = findGroup(rows, info.parentId)
    if (!parent) return
    placed.add(id)
    newSubgroups.add(id)
    const sub: NavSubgroup = { ...info.subgroup, children: [] }
    insertAfter(parent.children, sub, c => navNodeId(c) === info.prevId, info.prevId !== null)
  })

  // Version 1 layouts stored a flat tree. After new groups/subgroups exist,
  // move every page that is not inside a custom dropdown into its current
  // default parent so the nested structure appears.
  if (isV1) {
    rehomeV1Leaves(rows, index, placed)
  }

  // A previously top-level link that is now a child of a newly introduced
  // group or subgroup is pulled into that container.
  const pullInto = (containerChildren: NavGroupChild[] | NavLeaf[], hrefs: string[], asSubgroup: boolean) => {
    for (const href of hrefs) {
      const leaf = pullTopLevelLeaf(rows, href)
      if (!leaf) continue
      if (asSubgroup) (containerChildren as NavLeaf[]).push(leaf)
      else (containerChildren as NavGroupChild[]).push(leaf)
    }
  }
  newGroups.forEach(groupId => {
    const group = findGroup(rows, groupId)
    const defGroup = index.groups.get(groupId)?.group
    if (!group || !defGroup) return
    for (const child of defGroup.children) {
      if (isNavSubgroup(child)) {
        let sub = group.children.find((c): c is NavSubgroup => isNavSubgroup(c) && c.id === child.id)
        if (!sub) {
          sub = { ...child, children: [] }
          group.children.push(sub)
          placed.add(child.id)
        }
        pullInto(sub.children, child.children.map(l => l.href), true)
      } else {
        pullInto(group.children, [child.href], false)
      }
    }
  })
  newSubgroups.forEach(subId => {
    const hit = findSubgroup(rows, subId)
    const defSub = index.subgroups.get(subId)?.subgroup
    if (!hit || !defSub) return
    pullInto(hit.subgroup.children, defSub.children.map(l => l.href), true)
  })

  // 2) Links not placed anywhere (new in code, or their saved parent vanished).
  for (const id of index.orderedIds) {
    const info = index.leaves.get(id)
    if (!info || placed.has(id)) continue
    placed.add(id)
    placeLeaf(rows, info, index)
  }

  // Drop newly-inserted code groups / subgroups that ended up with nothing in them.
  return rows.map(row => row.flatMap((item): NavTopItem[] => {
    if (!isNavGroup(item)) return [item]
    const children = item.children.filter(child => {
      if (isNavSubgroup(child) && newSubgroups.has(child.id) && child.children.length === 0) return false
      return true
    })
    if (newGroups.has(item.id) && children.length === 0) return []
    return [{ ...item, children }]
  }))
}

// ─── Serialize: render tree → saved layout ───────────────────────────────────

export function layoutFromRows(rows: NavTopItem[][], def: NavTopItem[][] = DEFAULT_NAV_ROWS): NavLayout {
  return {
    version: NAV_LAYOUT_VERSION,
    rows: rows.map(row => row.map((item): SavedNavNode => {
      if (!isNavGroup(item)) return { type: 'link', id: (item as NavLeaf).href }
      return {
        type: 'group',
        id: item.id,
        label: item.label,
        children: item.children.map((child): SavedNavGroupChild => (
          isNavSubgroup(child)
            ? { type: 'subgroup', id: child.id, label: child.label, children: child.children.map(c => c.href) }
            : { type: 'link', id: child.href }
        )),
      }
    })),
    knownIds: allNavIds(def),
  }
}

/** Structural equality of two trees (ignores knownIds / icons). */
export function sameNavStructure(a: NavTopItem[][], b: NavTopItem[][]): boolean {
  return JSON.stringify(layoutFromRows(a).rows) === JSON.stringify(layoutFromRows(b).rows)
}

function normalizeLayout(layout: AnyNavLayout): NavLayout {
  if (layout.version === NAV_LAYOUT_VERSION) return layout
  return {
    version: NAV_LAYOUT_VERSION,
    knownIds: layout.knownIds,
    rows: layout.rows.map(row => row.map((node): SavedNavNode => {
      if (node.type === 'link') return node
      return { type: 'group', id: node.id, label: node.label, children: node.children }
    })),
  }
}

/** Parses an unknown value into a NavLayout, or null if invalid/missing. */
export function parseNavLayout(value: unknown): AnyNavLayout | null {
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

function filterSubgroup(sub: NavSubgroup, user: NavUser): NavSubgroup | null {
  if (!allowed(sub.requires, user)) return null
  const children = sub.children.filter(c => allowed(c.requires, user))
  return children.length ? { ...sub, children } : null
}

/** Removes items the user can't see, and groups / subgroups left empty. */
export function filterNavForUser(rows: NavTopItem[][], user: NavUser): NavTopItem[][] {
  return rows.map(row => row.flatMap((item): NavTopItem[] => {
    if (!allowed(item.requires, user)) return []
    if (!isNavGroup(item)) return [item]
    const children = item.children.flatMap((child): NavGroupChild[] => {
      if (isNavSubgroup(child)) {
        const filtered = filterSubgroup(child, user)
        return filtered ? [filtered] : []
      }
      return allowed(child.requires, user) ? [child] : []
    })
    return children.length ? [{ ...item, children }] : []
  }))
}
