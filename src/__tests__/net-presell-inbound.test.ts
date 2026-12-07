/**
 * Presell inbound netting (src/lib/inbound-onorder.ts).
 *
 * pushQty = max(0, onHand − amazonPending − wholesale) + netPresellInbound
 * netPresellInbound = max(0, inbound − gridPending − amazonPending)
 *
 * amazonPending is the same qty subtracted from on-hand. Paid Amazon MFN that
 * is also inside gridPending is counted in both presell terms on purpose.
 */
import { netPresellInbound } from '../lib/inbound-onorder'

function pushQty(onHand: number, amazonPending: number, wholesale: number, inbound: number, gridPending: number): number {
  return Math.max(0, onHand - amazonPending - wholesale) + netPresellInbound({ inbound, gridPending, amazonPending })
}

describe('netPresellInbound', () => {
  it('returns 0 when there is no presell inbound', () => {
    expect(netPresellInbound({ inbound: 0, gridPending: 3, amazonPending: 3 })).toBe(0)
    expect(netPresellInbound({ inbound: -1, gridPending: 0, amazonPending: 0 })).toBe(0)
  })

  it('subtracts grid pending and amazon pending, floored at 0', () => {
    expect(netPresellInbound({ inbound: 10, gridPending: 3, amazonPending: 0 })).toBe(7)
    expect(netPresellInbound({ inbound: 10, gridPending: 0, amazonPending: 3 })).toBe(7)
    expect(netPresellInbound({ inbound: 10, gridPending: 3, amazonPending: 3 })).toBe(4)
    expect(netPresellInbound({ inbound: 10, gridPending: 6, amazonPending: 6 })).toBe(0)
  })

  it('keeps the on-hand term and deducts amazon pending from presell as well', () => {
    // Non-Amazon grid pending is not in amazonPending.
    expect(pushQty(5, 0, 0, 10, 3)).toBe(12)
    // Paid Amazon MFN is in both gridPending and amazonPending.
    expect(pushQty(5, 3, 0, 10, 3)).toBe(6)
    // Amazon pending-payment is in amazonPending only (not on the grid).
    expect(pushQty(5, 3, 0, 10, 0)).toBe(9)
  })
})
