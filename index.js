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

    const pstHost = 'servizipst.' + 'giustizia' + '.it';
    const pstUrl = 'https://' + pstHost + '/PST/it/pst_2_6_1.wp';
    await page.goto(pstUrl, { waitUntil: 'networkidle', timeout: 35000 });

    const regPrefixMap = {
      '066': 'Abruzzo', '076': 'Basilicata', '079': 'Calabria', '080': 'Calabria',
      '063': 'Campania', '065': 'Campania', '037': 'Emilia-Romagna', '032': 'Friuli',
      '058': 'Lazio', '010': 'Liguria', '015': 'Lombardia', '042': 'Marche',
      '070': 'Molise', '001': 'Piemonte', '072': 'Puglia', '075': 'Puglia',
      '092': 'Sardegna', '082': 'Sicilia', '087': 'Sicilia', '048': 'Toscana',
      '022': 'Trentino', '054': 'Umbria', '007': 'Aosta', '027': 'Veneto'
    };
    const regName = regPrefixMap[idufficio.slice(0, 3)] || '';

    const regSel = page.locator('#regioneRicerca, select[name="regioneRicerca"]').first();
    if (await regSel.count() > 0 && regName) {
      const regVal = await regSel.evaluate((el, r) => {
        const o = Array.from(el.options).find(opt => opt.text.toLowerCase().includes(r.toLowerCase()));
        return o ? o.value : null;
      }, regName);
      if (regVal) {
        await regSel.selectOption(regVal);
        const aggBtn = page.locator('input[name*="aggiorna" i]').first();
        if (await aggBtn.count() > 0) {
          await Promise.all([
            page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {}),
            aggBtn.evaluate(el => el.click())
          ]);
        }
        await page.waitForTimeout(1000);
      }
    }

    const cityPrefixMap = {
      '0320060099': 'Trieste', '0270420098': 'Venezia', '0270420065': 'Venezia',
      '0580910098': 'Roma', '0580910065': 'Roma', '0151460094': 'Milano',
      '0370060094': 'Bologna', '0222050099': 'Trento', '0012720095': 'Torino',
      '0100250093': 'Genova', '0480170090': 'Firenze', '0420020093': 'Ancona',
      '0540390094': 'Perugia', '0660490099': 'Aquila', '0700060095': 'Campobasso',
      '0630490096': 'Napoli', '0651160091': 'Salerno', '0720060097': 'Bari',
      '0750350091': 'Lecce', '0760630091': 'Potenza', '0790230090': 'Catanzaro',
      '0800630097': 'Reggio', '0820530098': 'Palermo', '0870150093': 'Catania',
      '0920090097': 'Cagliari'
    };
    const cityHint = cityPrefixMap[idufficio] || '';
    const uffSel = page.locator('#ufficioRicerca, select[name="ufficioRicerca"]').first();
    if (await uffSel.count() > 0) {
      const uffVal = await uffSel.evaluate((el, { id, city }) => {
        let o = Array.from(el.options).find(opt => (opt.value || '').includes(id));
        if (!o && city) {
          o = Array.from(el.options).find(opt => opt.text.toLowerCase().includes(city.toLowerCase()) && /tribunale/i.test(opt.text));
        }
        return o ? o.value : null;
      }, { id: idufficio, city: cityHint });
      if (uffVal) {
        await uffSel.selectOption(uffVal);
        const aggBtn2 = page.locator('input[name*="aggiorna" i]').nth(1);
        if (await aggBtn2.count() > 0) {
          await Promise.all([
            page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {}),
            aggBtn2.evaluate(el => el.click())
          ]);
        }
        await page.waitForTimeout(1000);
      }
    }

    const regisSel = page.locator('#registroRicerca, select[name="registroRicerca"]').first();
    if (await regisSel.count() > 0) {
      const regisVal = await regisSel.evaluate((el) => {
        const o = Array.from(el.options).find(opt => /contenzioso|ruolo generale|sicid/i.test(opt.text) && opt.value);
        return o ? o.value : null;
      });
      if (regisVal) {
        await regisSel.selectOption(regisVal);
        await page.waitForTimeout(800);
      }
    }

    // Captura se o clique no botão abre uma nova aba (popup) ou navega na mesma página
    const popupPromise = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);
    const step1Btn = page.locator('input[type="submit"]:not(.noscreen), button[type="submit"]:not(.noscreen)').last();
    if (await step1Btn.count() > 0) {
      await step1Btn.click({ force: true });
    }
    const popupPage = await popupPromise;
    const activePage = popupPage || page;
    await activePage.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {});
    await activePage.waitForTimeout(2500);

    // Se houver um botão/link interno para iniciar a busca anônima (es. "Accedi" / "Consultazione"), clica nele
    const startLink = activePage.locator('a:has-text("Consultazione"), a:has-text("Accedi"), a[href*="sicid" i], a[href*="contenzioso" i]').first();
    if (await startLink.count() > 0 && await activePage.locator('input').count() === 0) {
      await Promise.all([
        activePage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {}),
        startLink.click({ force: true })
      ]);
      await activePage.waitForTimeout(2000);
    }

    // Resolve reCAPTCHA ou CAPTCHA de imagem
    const siteKey = await activePage.evaluate(() => {
      const el = document.querySelector('[data-sitekey]');
      return el ? el.getAttribute('data-sitekey') : null;
    });
    if (siteKey && CAPTCHA_KEY) {
      const token = await solveCaptcha({ method: 'userrecaptcha', googlekey: siteKey, pageurl: activePage.url() });
      if (token) {
        await activePage.evaluate((t) => {
          document.querySelectorAll('[name="g-recaptcha-response"]').forEach(el => { el.value = t; });
        }, token);
      }
    }

    const captchaImg = activePage.locator('img[src*="captcha" i], img[id*="captcha" i]').first();
    if (await captchaImg.count() > 0 && CAPTCHA_KEY) {
      const buf = await captchaImg.screenshot();
      const code = await solveCaptcha({ method: 'base64', body: buf.toString('base64') });
      if (code) {
        const capInput = activePage.locator('input[name*="captcha" i], input[id*="captcha" i]').first();
        if (await capInput.count() > 0) await capInput.fill(code);
      }
    }

    // Preenche Numero e Anno
    const inpRuolo = activePage.locator('input[name*="numero" i], input[name*="ruolo" i], input[id*="numero" i], input[id*="ruolo" i]').first();
    if (await inpRuolo.count() > 0) await inpRuolo.fill(ruolo);

    const inpAnno = activePage.locator('input[name*="anno" i], input[id*="anno" i]').first();
    if (await inpAnno.count() > 0) await inpAnno.fill(anno);

    const step2Btn = activePage.locator('input[type="submit"]:not(.noscreen), button[type="submit"]:not(.noscreen), button:has-text("Ricerca"), button:has-text("Cerca")').last();
    if (await step2Btn.count() > 0) {
      await Promise.all([
        activePage.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {}),
        step2Btn.click({ force: true })
      ]);
      await activePage.waitForTimeout(2000);
    }

    const scraped = await activePage.evaluate(() => {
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

      const allInputs = Array.from(document.querySelectorAll('select, input')).map(el => (el.name || el.id || el.type)).filter(Boolean);
      const links = Array.from(document.querySelectorAll('main a, #content a, .content a')).map(a => a.innerText.trim() + ' -> ' + a.href).slice(0, 8);

      return {
        currentUrl: window.location.href,
        pageTitle: document.title,
        stato: info.stato || null,
        giudice: info.giudice || null,
        sezione: info.sezione || null,
        storico,
        allInputs,
        links
      };
    });

    await browser.close();

    if (scraped.stato || scraped.giudice || scraped.storico.length > 0) {
      cache.set(key, scraped);
      return res.json(scraped);
    }

    return res.status(502).json({
      error: 'PST_FINAL_CHECK',
      currentUrl: scraped.currentUrl,
      allInputs: scraped.allInputs,
      links: scraped.links
    });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Rodando na porta ' + PORT));
