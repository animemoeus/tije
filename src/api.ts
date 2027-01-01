/** Base URL of tije-api; see CLAUDE.md for what it serves. */
export const API = import.meta.env.VITE_API_URL ?? 'https://api.tije.info'

// Default Transjakarta route types shown on /.
export const DEFAULT_TJ_TYPES = ['BRT', 'Angkutan Umum Integrasi']

// LRT operators served by /lrt/* (unchecked by default).
export const LRT_OPERATORS = ['LRT Jakarta', 'LRT Jabodebek'] as const

// MRT operators served by /mrt/* (unchecked by default).
export const MRT_OPERATORS = ['MRT Jakarta'] as const

// Service types shown until the user picks a subset.
// Kept out of RouteMap.tsx so that file exports only components and Vite
// can Fast Refresh it.
export const DEFAULT_TYPES = [...DEFAULT_TJ_TYPES]

const LRT_OPERATOR_SET = new Set<string>(LRT_OPERATORS)
const MRT_OPERATOR_SET = new Set<string>(MRT_OPERATORS)

/** Result of partitioning the URL `?type` filter into Transjakarta, LRT, and MRT selections. */
export type SplitServiceTypes = {
  all: boolean
  tjTypes: Array<string>
  lrtOperators: Array<string>
  mrtOperators: Array<string>
  tjEnabled: boolean
  lrtEnabled: boolean
  mrtEnabled: boolean
  tjAll: boolean
  lrtAll: boolean
  mrtAll: boolean
}

/**
 * Splits selected service names from `?type` into Transjakarta route types,
 * LRT operators, and MRT operators. An empty list means every service.
 */
export function splitServiceTypes(types: Array<string>): SplitServiceTypes {
  if (types.length === 0) {
    return {
      all: true,
      tjTypes: [],
      lrtOperators: [],
      mrtOperators: [],
      tjEnabled: true,
      lrtEnabled: true,
      mrtEnabled: true,
      tjAll: true,
      lrtAll: true,
      mrtAll: true,
    }
  }
  const tjTypes: Array<string> = []
  const lrtOperators: Array<string> = []
  const mrtOperators: Array<string> = []
  for (const t of types) {
    if (LRT_OPERATOR_SET.has(t)) lrtOperators.push(t)
    else if (MRT_OPERATOR_SET.has(t)) mrtOperators.push(t)
    else tjTypes.push(t)
  }
  return {
    all: false,
    tjTypes,
    lrtOperators,
    mrtOperators,
    tjEnabled: tjTypes.length > 0,
    lrtEnabled: lrtOperators.length > 0,
    mrtEnabled: mrtOperators.length > 0,
    tjAll: false,
    lrtAll: false,
    mrtAll: false,
  }
}
