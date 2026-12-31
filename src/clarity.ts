type ClarityFn = ((...args: Array<unknown>) => void) & {
  q?: Array<Array<unknown>>
}

type ClarityWindow = Window & {
  clarity?: ClarityFn
}

export const CLARITY_PROJECT_ID = 'yxggzxrs1j'
export const CLARITY_TAG_URL = `https://www.clarity.ms/tag/${CLARITY_PROJECT_ID}`

/** Loads the Microsoft Clarity tag once on the client and skips duplicate setups. */
export function initClarity(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false
  }

  const clarityWindow = window as ClarityWindow
  const hasClarityScript =
    document.querySelector('script[src*="clarity.ms/tag/"]') !== null ||
    Array.from(document.scripts).some((script) =>
      script.src.includes('clarity.ms/tag/'),
    )
  if (typeof clarityWindow.clarity === 'function' || hasClarityScript) {
    return false
  }

  const stub: ClarityFn = (...args) => {
    stub.q = stub.q ?? []
    stub.q.push(args)
  }
  clarityWindow.clarity = stub

  const script = document.createElement('script')
  script.async = true
  // Deprioritize analytics so it does not compete with critical map scripts.
  script.setAttribute('fetchpriority', 'low')
  script.src = CLARITY_TAG_URL

  const firstScript = document.getElementsByTagName('script').item(0)
  if (firstScript?.parentNode) {
    firstScript.parentNode.insertBefore(script, firstScript)
  } else {
    document.head.appendChild(script)
  }

  return true
}
