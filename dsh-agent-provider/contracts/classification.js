export function outcomeForErrorCategory(category) {
  if (category === 'cancelled') return { status: 'cancelled', stopReason: 'cancelled' }
  if (category === 'timeout') return { status: 'timeout', stopReason: 'deadline' }
  if (category === 'cleanup') return { status: 'failed', stopReason: 'cleanup' }
  if (['denied', 'refusal', 'remote-limit'].includes(category)) {
    return { status: 'failed', stopReason: category }
  }
  return { status: 'failed', stopReason: 'error' }
}
