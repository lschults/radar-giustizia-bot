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

    // TELA 1 - Passo 1: Seleciona regioneRicerca e dispara o postback de atualização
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
            aggBtn.click({ force: true })
          ]);
        }
        await page.waitForTimeout(1000);
      }
    }

    // TELA 1 - Passo 2: Seleciona ufficioRicerca pelo idufficio (ou nome da cidade) e atualiza registros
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
            aggBtn2.click({ force: true })
          ]);
        }
        await page.waitForTimeout(1000);
      }
    }

    // TELA 1 - Passo 3: Seleciona registroRicerca (Contenzioso Civile / Ruolo Generale)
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

    // TELA 1 - Passo 4: Clica no botão Avanti / Ricerca para abrir a Tela 2
    const step1Btn = page.locator('input[type="submit"]:not(.noscreen), button[type="submit"]:not(.noscreen)').last();
    if (await step1Btn.count() > 0) {
      await Promise.all([
        page.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {}),
        step1Btn.click({ force: true })
      ]);
      await page.waitForTimeout(1500);
    }

    // TELA 2 - Resolve reCAPTCHA ou CAPTCHA de imagem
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

    const captchaImg = page.locator('img[src*="captcha" i], img[id*="captcha" i]').first();
    if (await captchaImg.count() > 0 && CAPTCHA_KEY) {
      const buf = await captchaImg.screenshot();
      const code = await solveCaptcha({ method: 'base64', body: buf.toString('base64') });
      if (code) {
        const capInput = page.locator('input[name*="captcha" i], input[id*="captcha" i]').first();
        if (await capInput.count() > 0) await capInput.fill(code);
      }
    }

    // TELA 2 - Preenche Numero e Anno e clica em Ricerca
    const inpRuolo = page.locator('input[name*="numero" i], input[name*="ruolo" i], input[id*="numero" i]').first();
    if (await inpRuolo.count() > 0) await inpRuolo.fill(ruolo);

    const inpAnno = page.locator('input[name*="anno" i], input[id*="anno" i]').first();
    if (await inpAnno.count() > 0) await inpAnno.fill(anno);

    const step2Btn = page.locator('input[type="submit"]:not(.noscreen), button[type="submit"]:not(.noscreen)').last();
    if (await step2Btn.count() > 0) {
      await Promise.all([
        page.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {}),
        step2Btn.click({ force: true })
      ]);
      await page.waitForTimeout(2000);
    }

    // Extrai dados da tabela resultante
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
      const uffOpts = Array.from(document.querySelectorAll('#ufficioRicerca option')).map(o => o.value + ':' + o.text).slice(0, 5);
      const regisOpts = Array.from(document.querySelectorAll('#registroRicerca option')).map(o => o.value + ':' + o.text).slice(0, 5);

      return {
        pageTitle: document.title,
        stato: info.stato || null,
        giudice: info.giudice || null,
        sezione: info.sezione || null,
        storico,
        inputsFound: inputs,
        uffOpts,
        regisOpts
      };
    });

    await browser.close();

    if (scraped.stato || scraped.giudice || scraped.storico.length > 0) {
      cache.set(key, scraped);
      return res.json(scraped);
    }

    return res.status(502).json({
      error: 'PST_STEP2_INFO',
      debugTitle: scraped.pageTitle,
      inputsFound: scraped.inputsFound,
      uffOpts: scraped.uffOpts,
      regisOpts: scraped.regisOpts
    });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Rodando na porta ' + PORT));
