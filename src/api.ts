/** Base URL of tije-api; see CLAUDE.md for what it serves. */
export const API = import.meta.env.VITE_API_URL ?? 'https://api.tije.info'

// Default Transjakarta route types shown on /.
export const DEFAULT_TJ_TYPES = ['BRT', 'Angkutan Umum Integrasi']

// LRT operators served by /lrt/* and shown alongside Transjakarta by default.
export const LRT_OPERATORS = ['LRT Jakarta', 'LRT Jabodebek'] as const

// Service types shown until the user picks a subset.
// Kept out of RouteMap.tsx so that file exports only components and Vite
// can Fast Refresh it.
export const DEFAULT_TYPES = [...DEFAULT_TJ_TYPES, ...LRT_OPERATORS]

const LRT_OPERATOR_SET = new Set<string>(LRT_OPERATORS)

/** Result of partitioning the URL `?type` filter into Transjakarta and LRT selections. */
export type SplitServiceTypes = {
  all: boolean
  tjTypes: Array<string>
  lrtOperators: Array<string>
  tjEnabled: boolean
  lrtEnabled: boolean
  tjAll: boolean
  lrtAll: boolean
}

/**
 * Splits selected service names from `?type` into Transjakarta route types and
 * LRT operators. An empty list means every Transjakarta type and LRT operator.
 */
export function splitServiceTypes(types: Array<string>): SplitServiceTypes {
  if (types.length === 0) {
    return {
      all: true,
      tjTypes: [],
      lrtOperators: [],
      tjEnabled: true,
      lrtEnabled: true,
      tjAll: true,
      lrtAll: true,
    }
  }
  const tjTypes: Array<string> = []
  const lrtOperators: Array<string> = []
  for (const t of types) {
    if (LRT_OPERATOR_SET.has(t)) lrtOperators.push(t)
    else tjTypes.push(t)
  }
  return {
    all: false,
    tjTypes,
    lrtOperators,
    tjEnabled: tjTypes.length > 0,
    lrtEnabled: lrtOperators.length > 0,
    tjAll: false,
    lrtAll: false,
  }
}
