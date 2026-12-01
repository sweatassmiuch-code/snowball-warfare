import { chromium } from 'playwright'

const exe = process.env.CHROME || undefined
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--disable-dev-shm-usage', '--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 960, height: 540 } })
await page.goto('http://127.0.0.1:5199/?debug', { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => window.__sbw, null, { timeout: 60000 })
await page.waitForTimeout(2000)

// start a solo match with bots
await page.evaluate(() => {
  window.requestAnimationFrame = () => 0
  window.__sbw.startRide?.()
})
await page.waitForTimeout(8000)
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find(x => /START MATCH|RESUME/i.test(x.textContent))
  b && b.click()
  const G = window.__sbw.G
  if (G) { G.phase = 'live'; G.countdown = 0 }
})
await page.waitForTimeout(4000)

const measure = async (label) => {
  const t = await page.evaluate(() => {
    const s = window.__sbw
    const t0 = performance.now()
    for (let i = 0; i < 8; i++) s.step(1 / 30)
    window.__capture ? window.__capture(640, 0.6) : null
    return performance.now() - t0
  })
  console.log(label, (t / 8).toFixed(0), 'ms/frame')
}

await measure('a 640x360 default')
await page.evaluate(() => {
  const r = window.__sbw.renderer
  if (r) {
    r.shadowMap.enabled = false
    r.setPixelRatio(1)
    r.setSize(480, 270, false)
  }
})
await page.waitForTimeout(1000)
await measure('b 480x270 no shadow')
await page.evaluate(() => {
  const s = window.__sbw
  if (s.scene) s.scene.traverse(o => { if (o.isMesh && o.geometry && o.geometry.attributes.position?.count > 2000) o.visible = false })
})
await measure('c 480x270 + heavy meshes hidden')
await browser.close()
