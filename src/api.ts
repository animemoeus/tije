/** Base URL of tije-api; see CLAUDE.md for what it serves. */
export const API = import.meta.env.VITE_API_URL ?? 'https://api.tije.info'

// Default Transjakarta route types shown on /.
export const DEFAULT_TJ_TYPES = ['BRT', 'Angkutan Umum Integrasi']

// LRT operators served by /lrt/* (unchecked by default).
export const LRT_OPERATORS = ['LRT Jakarta', 'LRT Jabodebek'] as const

// MRT operators served by /mrt/* (unchecked by default).
export const MRT_OPERATORS = ['MRT Jakarta'] as const

// Train operators served by /rail/* (unchecked by default).
export const RAIL_OPERATORS = ['KRL Commuter Line', 'Whoosh'] as const

// Service types shown until the user picks a subset.
// Kept out of RouteMap.tsx so that file exports only components and Vite
// can Fast Refresh it.
export const DEFAULT_TYPES = [...DEFAULT_TJ_TYPES]

const LRT_OPERATOR_SET = new Set<string>(LRT_OPERATORS)
const MRT_OPERATOR_SET = new Set<string>(MRT_OPERATORS)
const RAIL_OPERATOR_SET = new Set<string>(RAIL_OPERATORS)

/** Result of partitioning the URL `?type` filter into Transjakarta, LRT, MRT, and train selections. */
export type SplitServiceTypes = {
  all: boolean
  tjTypes: Array<string>
  lrtOperators: Array<string>
  mrtOperators: Array<string>
  railOperators: Array<string>
  tjEnabled: boolean
  lrtEnabled: boolean
  mrtEnabled: boolean
  railEnabled: boolean
  tjAll: boolean
  lrtAll: boolean
  mrtAll: boolean
  railAll: boolean
}

/**
 * Splits selected service names from `?type` into Transjakarta route types,
 * LRT operators, MRT operators, and train operators. An empty list means every service.
 */
export function splitServiceTypes(types: Array<string>): SplitServiceTypes {
  if (types.length === 0) {
    return {
      all: true,
      tjTypes: [],
      lrtOperators: [],
      mrtOperators: [],
      railOperators: [],
      tjEnabled: true,
      lrtEnabled: true,
      mrtEnabled: true,
      railEnabled: true,
      tjAll: true,
      lrtAll: true,
      mrtAll: true,
      railAll: true,
    }
  }
  const tjTypes: Array<string> = []
  const lrtOperators: Array<string> = []
  const mrtOperators: Array<string> = []
  const railOperators: Array<string> = []
  for (const t of types) {
    if (LRT_OPERATOR_SET.has(t)) lrtOperators.push(t)
    else if (MRT_OPERATOR_SET.has(t)) mrtOperators.push(t)
    else if (RAIL_OPERATOR_SET.has(t)) railOperators.push(t)
    else tjTypes.push(t)
  }
  return {
    all: false,
    tjTypes,
    lrtOperators,
    mrtOperators,
    railOperators,
    tjEnabled: tjTypes.length > 0,
    lrtEnabled: lrtOperators.length > 0,
    mrtEnabled: mrtOperators.length > 0,
    railEnabled: railOperators.length > 0,
    tjAll: false,
    lrtAll: false,
    mrtAll: false,
    railAll: false,
  }
}
