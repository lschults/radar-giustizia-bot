const express = require('express');
const { chromium } = require('playwright');

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});

const CAPTCHA_KEY = process.env.TWOCAPTCHA_KEY || '';
const cache = new Map();

async function solveCaptcha(params) {
  if (!CAPTCHA_KEY) return null;
  const host = '2captcha' + '.com';
  const query = new URLSearchParams({ key: CAPTCHA_KEY, json: '1', ...params });
  const inRes = await fetch('https://' + host + '/in.php?' + query.toString()).then(r => r.json());
  if (inRes.status !== 1) return null;

  const reqId = inRes.request;
  for (let i = 0; i < 24; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const outRes = await fetch('https://' + host + '/res.php?key=' + CAPTCHA_KEY + '&action=get&id=' + reqId + '&json=1').then(r => r.json());
    if (outRes.status === 1) return outRes.request;
    if (outRes.request !== 'CAPCHA_NOT_READY') return null;
  }
  return null;
}

app.get('/', (req, res) => {
  res.json({ ok: true, service: 'Radar Italiano Giustizia Bot', captchaConfigured: Boolean(CAPTCHA_KEY) });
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
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const context = await browser.newContext({
      locale: 'it-IT',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
    });
    const page = await context.newPage();

    const pstHost = 'pst.' + 'giustizia' + '.it';
    const pstUrl = 'https://' + pstHost + '/PST/it/pst_2_6.wp';
    await page.goto(pstUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(2000);

    // Verifica se há link direto para o serviço anônimo de consulta de registros
    const serviceLink = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a'));
      const target = links.find(a => /consultazione|registri|servizi/i.test(a.href || '') && /pst_2_6|fascicol|anonim/i.test(a.href || ''));
      return target ? target.href : null;
    });
    if (serviceLink && serviceLink !== pstUrl) {
      await page.goto(serviceLink, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(1500);
    }

    // 1. Resolve reCAPTCHA v2 se existir na página
    const siteKey = await page.evaluate(() => {
      const el = document.querySelector('[data-sitekey]');
      return el ? el.getAttribute('data-sitekey') : null;
    });
    if (siteKey && CAPTCHA_KEY) {
      const token = await solveCaptcha({ method: 'userrecaptcha', googlekey: siteKey, pageurl: page.url() });
      if (token) {
        await page.evaluate((t) => {
          document.querySelectorAll('[name="g-recaptcha-response"]').forEach(el => { el.value = t; });
        }, token);
      }
    }

    // 2. Resolve CAPTCHA de imagem tradicional se existir na página
    const captchaImg = await page.$('img[src*="captcha" i], img[id*="captcha" i]');
    if (captchaImg && CAPTCHA_KEY) {
      const buf = await captchaImg.screenshot();
      const code = await solveCaptcha({ method: 'base64', body: buf.toString('base64') });
      if (code) {
        const capInput = await page.$('input[name*="captcha" i], input[id*="captcha" i]');
        if (capInput) await capInput.fill(code);
      }
    }

    // 3. Preenche os campos de Órgão, Ruolo e Anno no formulário HTML
    await page.evaluate(({ idufficio, ruolo, anno }) => {
      const selUff = document.querySelector('select[name*="ufficio" i], select[id*="ufficio" i]');
      if (selUff) {
        const opt = Array.from(selUff.options).find(o => (o.value || '').includes(idufficio));
        if (opt) {
          selUff.value = opt.value;
          selUff.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      const inpRuolo = document.querySelector('input[name*="ruolo" i], input[id*="ruolo" i], input[name*="numero" i]');
      if (inpRuolo) inpRuolo.value = ruolo;

      const inpAnno = document.querySelector('input[name*="anno" i], input[id*="anno" i]');
      if (inpAnno) inpAnno.value = anno;
    }, { idufficio, ruolo, anno });

    // 4. Submete o formulário se existir botão de busca
    const submitBtn = await page.$('input[type="submit"], button[type="submit"], button:has-text("Ricerca"), button:has-text("Cerca")');
    if (submitBtn) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}),
        submitBtn.click()
      ]);
      await page.waitForTimeout(1500);
    }

    // 5. Extrai os dados da tabela de resultado ou retorna diagnóstico detalhado
    const scraped = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('table tr')).map(tr =>
        Array.from(tr.querySelectorAll('th, td')).map(td => td.innerText.trim()).filter(Boolean)
      ).filter(r => r.length >= 2);

      const info = {};
      const storico = [];
      rows.forEach(r => {
        const k = r[0].toLowerCase();
        if (k.includes('stato')) info.stato = r[1];
        if (k.includes('giudice')) info.giudice = r[1];
        if (k.includes('sezione')) info.sezione = r[1];
        if (/^\d{2}\/\d{2}\/\d{4}$/.test(r[0])) {
          storico.push({ data: r[0], descrizione: r.slice(1).join(' — ') });
        }
      });

      return {
        pageTitle: document.title,
        stato: info.stato || null,
        giudice: info.giudice || null,
        sezione: info.sezione || null,
        storico
      };
    });

    await browser.close();

    if (scraped.stato || scraped.giudice || scraped.storico.length > 0) {
      cache.set(key, scraped);
      return res.json(scraped);
    }

    return res.status(502).json({ error: 'PST_FORM_NO_MATCH', debugTitle: scraped.pageTitle });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Rodando na porta ' + PORT));
