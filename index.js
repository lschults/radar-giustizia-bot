const express = require('express');
const { chromium } = require('playwright');

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});

const CAPTCHA_KEY = process.env.TWOCAPTCHA_KEY || '';
const cache = new Map();

async function solveRecaptcha(siteKey, pageUrl) {
  if (!CAPTCHA_KEY) return null;
  const host = '2captcha' + '.com';
  const inUrl = 'https://' + host + '/in.php?key=' + CAPTCHA_KEY + '&method=userrecaptcha&googlekey=' + siteKey + '&pageurl=' + encodeURIComponent(pageUrl) + '&json=1';
  const inRes = await fetch(inUrl).then(r => r.json());
  if (inRes.status !== 1) return null;

  const reqId = inRes.request;
  for (let i = 0; i < 24; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const resUrl = 'https://' + host + '/res.php?key=' + CAPTCHA_KEY + '&action=get&id=' + reqId + '&json=1';
    const outRes = await fetch(resUrl).then(r => r.json());
    if (outRes.status === 1) return outRes.request;
    if (outRes.request !== 'CAPCHA_NOT_READY') return null;
  }
  return null;
}

app.get('/', (req, res) => {
  res.json({ ok: true, service: 'Radar Italiano Giustizia Bot' });
});

app.get('/consultar', async (req, res) => {
  const idufficio = String(req.query.idufficio || '').replace(/\D/g, '');
  const ruolo = String(req.query.ruolo || '').replace(/\D/g, '');
  const anno = String(req.query.anno || '').replace(/\D/g, '');

  if (!idufficio || !ruolo || !anno) {
    return res.status(400).json({ error: 'Parametros invalidos' });
  }

  const key = idufficio + '_' + ruolo + '_' + anno;
  if (cache.has(key)) {
    return res.json(cache.get(key));
  }

  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage({ locale: 'it-IT' });
    const pstUrl = 'https://' + 'pst.giustizia' + '.it/PST/it/pst_2_6.wp';

    await page.goto(pstUrl, { waitUntil: 'networkidle', timeout: 30000 });

    const siteKey = await page.evaluate(() => {
      const el = document.querySelector('[data-sitekey]');
      return el ? el.getAttribute('data-sitekey') : null;
    });

    if (siteKey && CAPTCHA_KEY) {
      const token = await solveRecaptcha(siteKey, pstUrl);
      if (token) {
        await page.evaluate((t) => {
          const area = document.getElementById('g-recaptcha-response');
          if (area) area.value = t;
        }, token);
      }
    }

    const result = await page.evaluate(async ({ idufficio, ruolo, anno }) => {
      const api = '/GiustiziaCivile/api/fascicolo?idufficio=' + idufficio + '&registro=CC&ruolo=' + ruolo + '&anno=' + anno;
      const r = await fetch(api);
      if (!r.ok) return null;
      return await r.json();
    }, { idufficio, ruolo, anno });

    await browser.close();

    if (result && (result.stato || result.storico || result.giudice)) {
      cache.set(key, result);
      return res.json(result);
    }

    return res.status(502).json({ error: 'PST_UNAVAILABLE' });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Rodando na porta ' + PORT));
