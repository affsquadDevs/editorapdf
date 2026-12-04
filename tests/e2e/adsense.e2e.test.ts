import { afterAll, beforeAll, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext } from 'playwright-core'
import { BASE_URL } from '../helpers/browser'

const upstream = new URL(BASE_URL)
const productionOrigin = 'https://editorapdf.com'
const adOrigin = 'https://pagead2.googlesyndication.com'
const loader = `${adOrigin}/pagead/js/adsbygoogle.js?client=ca-pub-2980943706375055`

// Set E2E_ADSENSE_EXPECT_ENABLED=1 only for a build made with Vercel's production
// system variables. The exact same checks run against dev, local builds and preview.
const isProductionDeployment = process.env.E2E_ADSENSE_EXPECT_ENABLED === '1'

let browser: Browser
beforeAll(async () => {
  if (upstream.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(upstream.hostname)) {
    throw new Error('The AdSense regression test requires a loopback E2E_BASE_URL')
  }
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--dns-prefetch-disable'],
  })
})
afterAll(async () => { await browser?.close() })

async function mockAdSense(context: BrowserContext, origin: string) {
  const adRequests: string[] = []

  // Keep the browser's real document origin while serving app assets from loopback.
  // Fulfill the ad loader with inert JS and abort all other external requests.
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === origin) {
      // Only HTML and scripts are needed to hydrate this page. In particular,
      // Chrome may cancel a favicon request while Playwright is proxying it.
      if (!['document', 'script'].includes(request.resourceType())) return route.abort()
      url.protocol = upstream.protocol
      url.host = upstream.host
      const response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 1 })
      return route.fulfill({ response })
    }
    if (/(^|\.)(googlesyndication\.com|doubleclick\.net|adservice\.google\.com|googleadservices\.com)$/.test(url.hostname)) {
      adRequests.push(url.href)
    }
    if (url.href === loader) {
      return route.fulfill({
        contentType: 'application/javascript',
        headers: { 'access-control-allow-origin': origin },
        body: 'window.__adsenseMockLoaded = true',
      })
    }
    return route.abort()
  })

  return adRequests
}

it.each([
  productionOrigin,
  'https://editorapdf.com:8443',
  'https://www.editorapdf.com',
  'https://editorapdf.com.example.test',
  upstream.origin,
  'http://localhost',
  'http://[::1]',
  'https://editorapdf-ealjbxirg-eleuhas-projects.vercel.app',
  'https://editorapdf-eleuhas-projects.vercel.app',
  'https://editorapdf-git-master-eleuhas-projects.vercel.app',
  'https://editorapdf-k90xtz4nf-eleuhas-projects.vercel.app',
  'https://staging.editorapdf.com',
])('loads AdSense only when eligible on %s', async (origin) => {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const adRequests = await mockAdSense(context, origin)

    const page = await context.newPage()
    const response = await page.goto(`${origin}/en`, { waitUntil: 'networkidle' })
    expect(response?.status()).toBe(200)
    expect(new URL(page.url()).origin).toBe(origin)
    const html = await response!.text()
    expect(html).not.toContain(adOrigin)

    // The local GTM bootstrap is a hydration signal. Its network request is blocked.
    await page.locator('#gtm-script').waitFor({ state: 'attached' })
    await page.evaluate(() => new Promise<void>((resolve) => requestIdleCallback(() => resolve(), { timeout: 1000 })))

    const script = page.locator('script#adsense-script')
    const hint = page.locator(`head link[rel="dns-prefetch"][href="${adOrigin}"]`)
    if (isProductionDeployment && origin === productionOrigin) {
      await page.waitForFunction(() => Reflect.get(window, '__adsenseMockLoaded') === true)
      expect(adRequests).toEqual([loader])
      expect(await script.getAttribute('src')).toBe(loader)
      expect(await script.getAttribute('data-nscript')).toBe('lazyOnload')
      expect(await hint.count()).toBe(1)
    } else {
      expect(await script.count()).toBe(0)
      expect(await hint.count()).toBe(0)
      expect(adRequests).toEqual([])
    }
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
})

it('keeps direct editor visits free of AdSense and the public footer', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const adRequests = await mockAdSense(context, productionOrigin)
    const page = await context.newPage()
    const response = await page.goto(`${productionOrigin}/fr/edit`, { waitUntil: 'networkidle' })

    expect(response?.status()).toBe(200)
    expect(await page.locator('#adsense-script').count()).toBe(0)
    expect(await page.locator(`link[href="${adOrigin}"]`).count()).toBe(0)
    expect(await page.locator('footer a[href="/fr/privacy-policy"]').count()).toBe(0)
    expect(adRequests).toEqual([])
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
})

it.skipIf(!isProductionDeployment).each([
  ['/en', 'section[aria-labelledby="hero-heading"] a[href="/en/edit"]'],
  ['/en/blog/how-to-edit-a-pdf-online', 'article a[href="/en/edit"]'],
])('starts an ad-free document when entering the editor from %s', async (source, link) => {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const adRequests = await mockAdSense(context, productionOrigin)
    const page = await context.newPage()
    await page.goto(`${productionOrigin}${source}`, { waitUntil: 'networkidle' })
    await page.waitForFunction('window.__adsenseMockLoaded === true')

    const editor = `${productionOrigin}/en/edit`
    await Promise.all([
      page.waitForResponse(response => response.url() === editor && response.request().resourceType() === 'document'),
      page.locator(link).first().click(),
    ])
    await page.waitForURL(editor, { waitUntil: 'networkidle' })

    expect(await page.evaluate('window.__adsenseMockLoaded === undefined')).toBe(true)
    expect(await page.locator('#adsense-script').count()).toBe(0)
    expect(adRequests).toEqual([loader])

    await page.goBack({ waitUntil: 'networkidle' })
    await page.waitForURL(`${productionOrigin}${source}`)
    await page.waitForFunction('window.__adsenseMockLoaded === true')
    const adRequestsBeforeForward = adRequests.length

    await page.goForward({ waitUntil: 'networkidle' })
    await page.waitForURL(editor)
    expect(await page.evaluate('window.__adsenseMockLoaded === undefined')).toBe(true)
    expect(await page.locator('#adsense-script').count()).toBe(0)
    expect(adRequests).toHaveLength(adRequestsBeforeForward)
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
})
