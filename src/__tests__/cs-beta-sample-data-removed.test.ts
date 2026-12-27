import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { evaluateSendGate } from '../lib/cs-beta/send-gate'

const root = join(__dirname, '..')

describe('MAXIMUS sample data controls', () => {
  it('does not expose Load/Clear SAMPLE buttons or the sample seed API', () => {
    const manager = readFileSync(join(root, 'components/CsBetaManager.tsx'), 'utf8')
    expect(manager).not.toMatch(/Load SAMPLE data/)
    expect(manager).not.toMatch(/Clear SAMPLE data/)
    expect(manager).not.toMatch(/\/api\/cs-beta\/sample/)
    expect(manager).not.toMatch(/loadSample|clearSample|sampleBusy|sampleOpen/)

    expect(existsSync(join(root, 'app/api/cs-beta/sample/route.ts'))).toBe(false)
    expect(existsSync(join(root, 'lib/cs-beta/sample-data.ts'))).toBe(false)
  })

  it('still blocks sending leftover sample threads', () => {
    expect(evaluateSendGate({
      status: 'APPROVED',
      isSample: true,
      approvedResponse: 'Hello',
      replyToAddress: 'buyer@marketplace.amazon.com',
    }).ok).toBe(false)
  })
})
