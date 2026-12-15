// Probe-only admission for known fixture modules, not a production ownership audit.
export function assessFixtureOwners({ broken, activeOwners, constructedOwners }) {
  if (typeof broken === 'string' && broken) return { admitted: false, reason: 'host-preset-broken' }
  if (broken !== null || !Array.isArray(activeOwners) || !Array.isArray(constructedOwners) ||
      !activeOwners.every(id => typeof id === 'string' && id.length > 0) ||
      !constructedOwners.every(id => typeof id === 'string' && id.length > 0))
    return { admitted: false, reason: 'ownership-unverified' }
  if (!activeOwners.length || !constructedOwners.length) return { admitted: false, reason: 'missing-owner' }
  if (activeOwners.length !== 1 || constructedOwners.length !== 1)
    return { admitted: false, reason: 'multiple-owners' }
  return { admitted: true, reason: 'one-fixture-owner' }
}
