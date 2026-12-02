'use client'

import Script from 'next/script'
import { useEffect, useState } from 'react'

const AD_ORIGIN = 'https://pagead2.googlesyndication.com'
const APPROVED_ORIGIN = 'https://editorapdf.com'

export default function AdSense() {
  const [isApprovedOrigin, setIsApprovedOrigin] = useState(false)

  useEffect(() => {
    // The same prerendered page can be served on a Vercel deployment alias.
    setIsApprovedOrigin(window.location.origin === APPROVED_ORIGIN)
  }, [])

  if (!isApprovedOrigin) return null

  return (
    <>
      <link rel="dns-prefetch" href={AD_ORIGIN} />
      <Script
        id="adsense-script"
        async
        strategy="lazyOnload"
        src={`${AD_ORIGIN}/pagead/js/adsbygoogle.js?client=ca-pub-2980943706375055`}
        crossOrigin="anonymous"
      />
    </>
  )
}
