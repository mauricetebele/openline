/**
 * DB-backed checks for UPC import and atomic assignment.
 * Skips when DATABASE_URL is unset so CI without Postgres still passes.
 */
import { prisma } from '@/lib/prisma'
import {
  availableUpcCount,
  createRenewedAsinRequest,
  importBlankUpcs,
} from '@/lib/renewed-asin-requests/store'

const describeDb = process.env.DATABASE_URL ? describe : describe.skip

describeDb('renewed asin requests db', () => {
  const actor = { type: 'user' as const, id: 'test-admin', label: 'Tester' }

  beforeAll(async () => {
    await prisma.renewedAsinRequestEvent.deleteMany()
    await prisma.blankUpc.deleteMany()
    await prisma.renewedAsinRequest.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('imports valid UPCs, skips duplicates, and assigns a unique UPC per request', async () => {
    const imported = await importBlankUpcs(
      '036000291452\n012345678905\n036000291452\n123456789013',
      actor,
    )
    expect(imported.imported).toBe(2)
    expect(imported.duplicatesInFile).toContain('036000291452')
    expect(imported.invalid.some(r => r.raw === '123456789013')).toBe(true)

    const [a, b] = await Promise.all([
      createRenewedAsinRequest({
        referenceAsin: 'B08N5WRWNW',
        referenceTitle: 'Apple iPhone 12, 64GB, Black - Unlocked (Renewed)',
        differences: [{ attribute: 'Storage', referenceValue: '64GB', newValue: '128GB' }],
      }, actor),
      createRenewedAsinRequest({
        referenceAsin: 'B08N5WRWNW',
        referenceTitle: 'Apple iPhone 12, 64GB, Black - Unlocked (Renewed)',
        differences: [{ attribute: 'Color', referenceValue: 'Black', newValue: 'White' }],
      }, actor),
    ])

    expect(a.assignedUpc).toBeTruthy()
    expect(b.assignedUpc).toBeTruthy()
    expect(a.assignedUpc).not.toBe(b.assignedUpc)
    expect(a.newTitle).toContain('128GB')
    expect(b.newTitle).toContain('White')
    expect(await availableUpcCount()).toBe(0)
  })
})
