const express = require('express');
const { chromium } = require('playwright');

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});

const CAPTCHA_KEY = process.env.TWOCAPTCHA_KEY || '';
const cache = new Map();
const pvpCache = new Map();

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
  res.json({ ok: true, service: 'Radar Italiano Giustizia & PVP Bot', captchaConfigured: Boolean(CAPTCHA_KEY) });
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

    const regSel = page.locator('#regioneRicerca').first();
    if (await regSel.count() > 0 && regName) {
      const regVal = await regSel.evaluate((el, r) => {
        const o = Array.from(el.options).find(opt => opt.text.toLowerCase().includes(r.toLowerCase()));
        return o ? o.value : null;
      }, regName);
      if (regVal) {
        await regSel.selectOption(regVal);
        await page.locator('input[name*="aggiorna" i]').first().evaluate(el => el.click()).catch(() => {});
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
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
    const uffSel = page.locator('#ufficioRicerca').first();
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
        await page.locator('input[name*="aggiorna" i]').nth(1).evaluate(el => el.click()).catch(() => {});
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      }
    }

    const regisSel = page.locator('#registroRicerca').first();
    if (await regisSel.count() > 0) {
      const regisVal = await regisSel.evaluate((el) => {
        const o = Array.from(el.options).find(opt => /contenzioso|ruolo generale|sicid/i.test(opt.text) && opt.value);
        return o ? o.value : null;
      });
      if (regisVal) await regisSel.selectOption(regisVal);
    }

    const step1Btn = page.locator('input[type="submit"]:not(.noscreen), button[type="submit"]:not(.noscreen)').last();
    if (await step1Btn.count() > 0) {
      await Promise.all([
        page.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {}),
        step1Btn.click({ force: true })
      ]);
      await page.waitForTimeout(3000);
    }

    const visibleInputs = page.locator('input:visible');
    const countInputs = await visibleInputs.count();

    if (countInputs >= 2) {
      await visibleInputs.nth(0).fill(ruolo);
      await visibleInputs.nth(1).fill(anno);

      const captchaImg = page.locator('img[src*="captcha" i]:visible, img:visible').filter({ hasNot: page.locator('[src*="logo" i], [src*="banner" i], [src*="stemma" i]') }).first();
      if (countInputs >= 3 && await captchaImg.count() > 0 && CAPTCHA_KEY) {
        const buf = await captchaImg.screenshot();
        const code = await solveCaptcha({ method: 'base64', body: buf.toString('base64') });
        if (code) await visibleInputs.nth(2).fill(code);
      }

      const searchBtn = page.locator('button:visible, input[type="submit"]:visible').filter({ hasText: /ricerca|cerca|avanti/i }).first();
      if (await searchBtn.count() > 0) {
        await searchBtn.click({ force: true });
      } else {
        await page.keyboard.press('Enter');
      }
      await page.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {});
      await page.waitForTimeout(2500);
    }

    const pageText = await page.locator('body').innerText();
    const lines = pageText.split('\n').map(l => l.trim()).filter(Boolean);
    const storico = [];
    let stato = null;
    let giudice = null;

    for (let i = 0; i < lines.length; i++) {
      if (/stato fascicolo|stato:/i.test(lines[i]) && lines[i + 1]) stato = lines[i + 1];
      if (/giudice:/i.test(lines[i]) && lines[i + 1]) giudice = lines[i + 1];
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(lines[i]) && lines[i + 1]) {
        storico.push({ data: lines[i], descrizione: lines[i + 1] });
      }
    }

    await browser.close();

    if (stato || giudice || storico.length > 0) {
      const payload = { stato, giudice, storico };
      cache.set(key, payload);
      return res.json(payload);
    }

    return res.status(502).json({
      error: 'PST_SHADOW_CHECK',
      visibleInputsCount: countInputs,
      textPreview: lines.slice(0, 25)
    });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({ error: err.message });
  }
});
app.get('/pvp-imoveis', async (req, res) => {
  const comune = String(req.query.comune || '').trim();
  const regione = String(req.query.regione || '').trim();
  const prezzoMax = req.query.prezzoMax ? Number(req.query.prezzoMax) : 0;
  const pageNumber = Math.max(0, Number(req.query.page || 0));

  const cKey = `pvp_${comune}_${regione}_${prezzoMax}_${pageNumber}`;
  if (pvpCache.has(cKey)) {
    const entry = pvpCache.get(cKey);
    if (Date.now() - entry.ts < 30 * 60 * 1000) {
      return res.json(entry.data);
    }
  }

  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const context = await browser.newContext({
      locale: 'it-IT',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    });
    const page = await context.newPage();

    const pvpHost = 'pvp.' + 'giustizia' + '.it';
    const pvpHome = 'https://' + pvpHost + '/pvp/it/homepage.page';
    const pvpApi  = 'https://' + pvpHost + '/pvp-rest/api/v1/annunci/search';

    await page.goto(pvpHome, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const payload = {
      categoria: 'IMMOBILI',
      comune: comune,
      regione: regione,
      prezzoMax: prezzoMax > 0 ? prezzoMax : null,
      pageSize: 20,
      pageNumber: pageNumber,
      ordinamento: 'DATA_VENDITA_ASC'
    };

    const apiResp = await page.evaluate(async ({ url, body }) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!r.ok) return { error: r.status };
      return await r.json();
    }, { url: pvpApi, body: payload });

    await browser.close();

    if (apiResp && !apiResp.error) {
      const rawList = apiResp.content || apiResp.annunci || [];
      const items = rawList.map(row => ({
        id: row.idAnnuncio || row.id || '',
        titulo: row.titolo || row.tipologia || 'Imóvel em Leilão Judicial',
        comune: row.comune || 'Itália',
        prov: row.provincia || '',
        regione: row.regione || '',
        endereco: row.indirizzo || '',
        base: Number(row.prezzoBase || 0),
        minima: Number(row.offertaMinima || row.prezzoBase || 0),
        data: row.dataVendita ? String(row.dataVendita).slice(0, 10) : 'Consultar edital',
        trib: row.tribunale || 'Tribunale Ordinario',
        foto: row.urlImmagine || row.foto || '',
        url: pvpHome
      }));

      const out = { ok: true, total: Number(apiResp.totalElements || items.length), items };
      pvpCache.set(cKey, { ts: Date.now(), data: out });
      return res.json(out);
    }

    return res.status(502).json({ ok: false, status: apiResp ? apiResp.error : 'EMPTY' });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({ ok: false, error: err.message });
  }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Rodando na porta ' + PORT));
