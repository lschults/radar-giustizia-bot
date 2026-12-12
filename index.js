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

    // URL oficial do Contenzioso Civile no Servizi PST Giustizia
    const pstHost = 'servizipst.' + 'giustizia' + '.it';
    const pstUrl = 'https://' + pstHost + '/PST/it/pst_2_6_1.wp';
    await page.goto(pstUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(1500);

    // 1. Seleciona a Região correspondente ao prefixo do idufficio (ex: 032 -> Friuli-Venezia Giulia)
    const regPrefixMap = {
      '066': 'Abruzzo', '076': 'Basilicata', '079': 'Calabria', '080': 'Calabria',
      '063': 'Campania', '065': 'Campania', '037': 'Emilia-Romagna', '032': 'Friuli-Venezia Giulia',
      '058': 'Lazio', '010': 'Liguria', '015': 'Lombardia', '042': 'Marche',
      '070': 'Molise', '001': 'Piemonte', '072': 'Puglia', '075': 'Puglia',
      '092': 'Sardegna', '082': 'Sicilia', '087': 'Sicilia', '048': 'Toscana',
      '022': 'Trentino-Alto Adige', '054': 'Umbria', '007': 'Valle d\'Aosta', '027': 'Veneto'
    };
    const regName = regPrefixMap[idufficio.slice(0, 3)] || '';

    const regSel = await page.$('select[name*="regione" i], select[id*="regione" i]');
    if (regSel && regName) {
      await page.evaluate(({ el, regName }) => {
        const opt = Array.from(el.options).find(o => o.text.toLowerCase().includes(regName.toLowerCase()));
        if (opt) {
          el.value = opt.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, { el: regSel, regName });
      await page.waitForTimeout(1500);
    }

    // 2. Seleciona o Ufficio Giudiziario pelo idufficio
    const uffSel = await page.$('select[name*="ufficio" i], select[id*="ufficio" i]');
    if (uffSel) {
      await page.evaluate(({ el, idufficio }) => {
        const opt = Array.from(el.options).find(o => (o.value || '').includes(idufficio));
        if (opt) {
          el.value = opt.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, { el: uffSel, idufficio });
      await page.waitForTimeout(1500);
    }

    // 3. Seleciona o Registro (Ruolo Generale - Contenzioso Civile)
    const regisSel = await page.$('select[name*="registro" i], select[id*="registro" i]');
    if (regisSel) {
      await page.evaluate((el) => {
        const opt = Array.from(el.options).find(o => /ruolo generale|contenzioso|sicid/i.test(o.text) && o.value);
        if (opt) {
          el.value = opt.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, regisSel);
      await page.waitForTimeout(1500);
    }

    // 4. Resolve reCAPTCHA ou CAPTCHA de imagem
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

    const captchaImg = await page.$('img[src*="captcha" i], img[id*="captcha" i]');
    if (captchaImg && CAPTCHA_KEY) {
      const buf = await captchaImg.screenshot();
      const code = await solveCaptcha({ method: 'base64', body: buf.toString('base64') });
      if (code) {
        const capInput = await page.$('input[name*="captcha" i], input[id*="captcha" i]');
        if (capInput) await capInput.fill(code);
      }
    }

    // 5. Preenche Numero e Anno e submete
    await page.evaluate(({ ruolo, anno }) => {
      const inpRuolo = document.querySelector('input[name*="numero" i], input[name*="ruolo" i], input[id*="numero" i]');
      if (inpRuolo) inpRuolo.value = ruolo;
      const inpAnno = document.querySelector('input[name*="anno" i], input[id*="anno" i]');
      if (inpAnno) inpAnno.value = anno;
    }, { ruolo, anno });

    const submitBtn = await page.$('input[type="submit"], button[type="submit"], input[value*="Ricerca" i], button:has-text("Ricerca")');
    if (submitBtn) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}),
        submitBtn.click()
      ]);
      await page.waitForTimeout(1500);
    }

    // 6. Extrai dados da tabela resultante ou retorna os campos encontrados para ajuste fino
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

      const inputs = Array.from(document.querySelectorAll('select, input[type="text"]')).map(el => el.name || el.id).filter(Boolean);

      return {
        pageTitle: document.title,
        stato: info.stato || null,
        giudice: info.giudice || null,
        sezione: info.sezione || null,
        storico,
        inputsFound: inputs
      };
    });

    await browser.close();

    if (scraped.stato || scraped.giudice || scraped.storico.length > 0) {
      cache.set(key, scraped);
      return res.json(scraped);
    }

    return res.status(502).json({ error: 'PST_STEP_INFO', debugTitle: scraped.pageTitle, inputsFound: scraped.inputsFound });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Rodando na porta ' + PORT));
