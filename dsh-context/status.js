// The browser never receives the tool result, candidate sequences or recovery IDs.
import { projectHistory } from './engine/history.js'

const count = n => Number.isSafeInteger(n) && n >= 0

function project({ status, safety, memory, accounting, invalidated, composition, history }) {
  const result = { available:false, safety }
  if (['scope-changed','model-limits-changed'].includes(invalidated)) result.invalidated = invalidated
  if (safety.recovery && accounting) {
    const { pairs, partial, reductionTokens, pages, readTokens } = accounting
    if (count(pairs) && pairs <= 32 && typeof partial === 'boolean' && count(pages) &&
        (readTokens === null || count(readTokens)) &&
        (pairs ? Number.isSafeInteger(reductionTokens) : reductionTokens === null))
      result.accounting = { pairs, partial, reductionTokens, pages, readTokens }
  }
  if (!status) return result
  const { measuredAt, window, reserve, budget, tokens, remaining, band, pressure, mode, action, proposal } = status
  if (![measuredAt,window,reserve,budget,tokens,remaining].every(count) || !measuredAt ||
      !budget || window - reserve !== budget || remaining !== Math.max(0,budget-tokens) ||
      !['healthy','normal','elevated','high','critical'].includes(band) ||
      !['normal','high'].includes(pressure) || !['observe','shadow'].includes(mode) ||
      !['none','unavailable','turn-unverified','proposed','no-gain'].includes(action)) return result
  Object.assign(result, { available:true, measuredAt, window, reserve, budget, tokens, remaining,
    band, pressure, mode, action })
  if (memory) result.memory = memory
  if (composition) {
    const { basis, scannedNodes, totalNodes, system, conversation, toolResults, other,
      unscannedSurface, pending, unattributed } = composition
    const values = [system,conversation,toolResults,other,unscannedSurface,pending,unattributed]
    if (['none','estimated','usage'].includes(basis) && count(scannedNodes) && count(totalNodes) &&
        scannedNodes === Math.min(256,totalNodes) && (scannedNodes < totalNodes || unscannedSurface === 0) &&
        values.every(count) && values.reduce((sum,value)=>sum+value,0) === tokens)
      result.composition = { source:'host-token-meter', basis, scannedNodes, totalNodes, system,
        conversation, toolResults, other, unscannedSurface, pending, unattributed }
  }
  if (status.fallback === 'no-scoped-adapter') result.fallback = status.fallback
  if (action === 'proposed' || action === 'no-gain') {
    if (Array.isArray(proposal?.candidates) && count(proposal.estimatedSavings) && typeof proposal.partial === 'boolean')
      result.proposal = { count:proposal.candidates.length, estimatedSavings:proposal.estimatedSavings, partial:proposal.partial }
    else result.action = 'unavailable'
  }
  // History follows only a valid, available measurement. Invalidation or a
  // missing status never leaks earlier entries.
  const projectedHistory = projectHistory(history)
  if (projectedHistory) result.history = projectedHistory
  return result
}

export function registerStatus(ctx, describe) {
  ctx.inject?.(['webServer','sessions'], sub => {
    sub.effect(() => sub.webServer.register({
      kind:'exact', path:'/context-status/session', auth:'required',
      async handler(req,res,peer) {
        const send = (code, data = {}) => {
          res.writeHead(code, { 'content-type':'application/json', 'cache-control':'private, no-store' })
          res.end(JSON.stringify(data))
        }
        if (peer?.principal?.kind !== 'owner') return send(403)
        if (req.method !== 'GET') return send(405)
        try {
          const ids = new URL(req.url,'http://localhost').searchParams.getAll('sessionId')
          if (ids.length !== 1 || !ids[0].trim()) return send(400)
          const [sessionId] = ids
          const session = sub.sessions.get(sessionId)
          const unavailable = () => send(200,{ sessionId, available:false })
          if (!session?.header || session.id !== sessionId) return unavailable()
          const {version,cwd} = session.header
          if (!count(version)) return unavailable()
          const result = project(describe(session))
          if (sub.sessions.get(sessionId) !== session || session.id !== sessionId ||
              session.header.version !== version || session.header.cwd !== cwd) return unavailable()
          return send(200,{ sessionId, version, ...result })
        } catch { return send(500) }
      },
    }), 'context: owner session status')
  })
}
