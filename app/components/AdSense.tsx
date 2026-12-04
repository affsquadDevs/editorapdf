'use client'

import { usePathname } from 'next/navigation'
import Script from 'next/script'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isEditorPathname } from '../lib/editorRoute'
import { adsenseApprovedOrigin, adsenseOrigin, adsenseScriptUrl } from '../lib/adsense'

function followEditorBoundaryLink(event: MouseEvent) {
  if (
    event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey ||
    event.metaKey || event.shiftKey || !(event.target instanceof Element)
  ) return

  const link = event.target.closest<HTMLAnchorElement>('a[href]')
  if (
    !link || link.origin !== window.location.origin || link.hasAttribute('download') ||
    (link.target && link.target !== '_self')
  ) return

  // Allow the anchor's default document navigation before Next.js can intercept it.
  if (isEditorPathname(link.pathname) !== isEditorPathname(window.location.pathname)) {
    event.stopPropagation()
  }
}

export default function AdSense() {
  const pathname = usePathname()
  const isEditor = isEditorPathname(pathname)
  const documentStartedInEditor = useRef(false)
  const [isApprovedOrigin, setIsApprovedOrigin] = useState(false)

  useEffect(() => {
    // The same prerendered page can be served on a Vercel deployment alias.
    if (window.location.origin !== adsenseApprovedOrigin) return

    documentStartedInEditor.current = isEditorPathname(window.location.pathname)
    setIsApprovedOrigin(true)
    window.addEventListener('click', followEditorBoundaryLink, true)
    return () => window.removeEventListener('click', followEditorBoundaryLink, true)
  }, [])

  useLayoutEffect(() => {
    // Cover programmatic navigation too. An existing Auto Ads runtime belongs to its document.
    if (isApprovedOrigin && documentStartedInEditor.current !== isEditor) {
      window.location.reload()
    }
  }, [isApprovedOrigin, isEditor])

  if (!isApprovedOrigin || isEditor || documentStartedInEditor.current) return null

  return (
    <>
      <link rel="dns-prefetch" href={adsenseOrigin} />
      <Script
        id="adsense-script"
        async
        strategy="lazyOnload"
        src={adsenseScriptUrl}
        crossOrigin="anonymous"
      />
    </>
  )
}
