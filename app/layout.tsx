import type { Metadata, Viewport } from 'next'
import './globals.css'
import Script from 'next/script'

const siteUrl = 'https://editorapdf.com'
const siteName = 'EditoraPDF'
const siteDescription = 'Edit PDF documents online instantly without installing software or creating an account. Quick, powerful PDF editing in your browser. No downloads, no signup, 100% free and private.'
const siteTitle = 'Edit PDF Online Free - No Installation, No Signup Required | EditoraPDF'

// Google Tag Manager Container ID
const GTM_ID = 'GTM-P5DF8WL7'

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: siteTitle,
    template: `%s | ${siteName}`,
  },
  description: siteDescription,
  authors: [{ name: 'EditoraPDF Team', url: siteUrl }],
  creator: 'EditoraPDF',
  publisher: 'EditoraPDF',
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: siteUrl,
    title: siteTitle,
    description: siteDescription,
    siteName: siteName,
    images: [
      {
        url: `${siteUrl}/og/og-image.png`,
        width: 1200,
        height: 630,
        alt: 'EditoraPDF - Professional PDF Editor - Edit PDF documents online instantly without installation or signup',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: siteTitle,
    description: siteDescription,
    images: [`${siteUrl}/og/og-image.png`],
    creator: '@editora_pdf',
    site: '@editora_pdf',
  },
  category: 'technology',
  applicationName: 'EditoraPDF',
  referrer: 'origin-when-cross-origin',
  appleWebApp: {
    capable: true,
    title: 'EditoraPDF',
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.png', type: 'image/png', sizes: '32x32' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: [
      { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
  manifest: '/manifest.json',
  other: {
    'mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-status-bar-style': 'black-translucent',
    'format-detection': 'telephone=no',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // No maximumScale — let users zoom freely (WCAG 1.4.4 / a11y).
  userScalable: true,
  viewportFit: 'cover', // Enable safe-area-inset support
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#0f172a' },
    { media: '(prefers-color-scheme: dark)', color: '#0f172a' },
  ],
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // Static <html lang="en"> so every route can be statically/edge-rendered (no headers()).
  // Localized routes correct documentElement.lang on the client via the [locale] layout;
  // the non-locale tree (blog, site-index) is English, so "en" is already correct there.
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Google Tag Manager - Load after page is interactive to improve performance */}
        <Script
          id="gtm-script"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','${GTM_ID}');`,
          }}
        />
        {/* End Google Tag Manager */}
        {/* Google AdSense — lazyOnload: ads are below the fold, so defer until the
            browser is idle to protect LCP/INP/TBT instead of competing during load. */}
        <Script
          id="adsense-script"
          async
          strategy="lazyOnload"
          src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-2980943706375055"
          crossOrigin="anonymous"
        />
        {/* End Google AdSense */}
        {/* Trustpilot TrustBox script — below-fold footer widget; lazyOnload to keep it
            off the critical path. */}
        <Script
          id="trustpilot-script"
          strategy="lazyOnload"
          src="//widget.trustpilot.com/bootstrap/v5/tp.widget.bootstrap.min.js"
        />
        {/* End Trustpilot TrustBox script */}
        
        <link rel="dns-prefetch" href="https://pagead2.googlesyndication.com" />
        <link rel="dns-prefetch" href="https://www.googletagmanager.com" />
        <link rel="dns-prefetch" href="https://widget.trustpilot.com" />
        <link rel="preload" href="/logo.svg" as="image" type="image/svg+xml" fetchPriority="high" />

        {/* Content Security Policy hints */}
        <meta httpEquiv="Content-Security-Policy" content="upgrade-insecure-requests" />
        
      </head>
      <body className="antialiased">
        {/* Google Tag Manager (noscript) */}
        <noscript>
          <iframe
            src={`https://www.googletagmanager.com/ns.html?id=${GTM_ID}`}
            height="0"
            width="0"
            style={{ display: 'none', visibility: 'hidden' }}
          />
        </noscript>
        {/* End Google Tag Manager (noscript) */}
        
        {/* Skip to main content link for accessibility */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-primary-500 focus:text-white focus:rounded-md focus:shadow-lg"
        >
          Skip to main content
        </a>
        
        {/* Background with gradient mesh */}
        <div className="fixed inset-0 bg-mesh -z-10" aria-hidden="true" />
        <div className="fixed inset-0 bg-grid opacity-30 -z-10" aria-hidden="true" />
        
        {/* Main Content — skip-link target; tabIndex=-1 so the skip link moves focus here */}
        <div id="main-content" tabIndex={-1} className="relative min-h-screen flex flex-col outline-none">
          {children}
        </div>
      </body>
    </html>
  )
}
