// Descarga los precios diarios, calcula la fuerza relativa y regenera index.html.
// Uso: node actualizar.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(await fs.readFile(path.join(DIR, 'tickers.json'), 'utf8'));
const VENTANA = 25; // sesiones con las que se compara la fuerza relativa de hoy

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, b) => (a != null && b ? +((a / b - 1) * 100).toFixed(2) : null);

async function historico(ticker) {
  for (let intento = 0; intento < 3; intento++) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=2y&interval=1d`;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const res = (await r.json()).chart.result[0];
      const q = res.indicators.quote[0];
      const adj = res.indicators.adjclose?.[0]?.adjclose;
      const filas = [];
      res.timestamp.forEach((ts, k) => {
        if (q.close[k] == null) return;
        filas.push({
          f: new Date(ts * 1000).toISOString().slice(0, 10),
          o: q.open[k], h: q.high[k], l: q.low[k], c: q.close[k],
          a: adj?.[k] ?? q.close[k],
        });
      });
      if (filas.length > VENTANA) return filas;
      throw new Error('histórico corto');
    } catch (e) {
      if (intento === 2) console.warn(`  sin datos: ${ticker} (${e.message})`);
      await espera(700 * (intento + 1));
    }
  }
  return null;
}

async function descargar(tickers) {
  const datos = {};
  const cola = [...new Set(tickers)];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (cola.length) {
      const t = cola.shift();
      datos[t] = await historico(t);
    }
  }));
  return datos;
}

// Fuerza relativa: dónde está hoy el cociente ETF / referencia frente a sus últimas sesiones.
// 100 % = el cociente marca máximo de la ventana; 0 % = mínimo.
function serieRS(filas, ref) {
  const cociente = filas.filter((x) => ref.has(x.f)).map((x) => x.a / ref.get(x.f));
  const rsEn = (atras = 0) => {
    const fin = cociente.length - atras;
    if (fin < VENTANA) return null;
    const v = cociente.slice(fin - VENTANA, fin);
    const hoy = v[v.length - 1];
    const debajo = v.slice(0, -1).filter((x) => x < hoy).length;
    return Math.round((debajo / (VENTANA - 1)) * 100);
  };
  // la línea de fuerza relativa de las últimas sesiones, en base 100
  const base = cociente[cociente.length - 26] ?? cociente[0];
  rsEn.linea = cociente.slice(-26).map((x) => +((x / base) * 100).toFixed(3));
  return rsEn;
}

function metricas(filas, ref) {
  const n = filas.length;
  const u = filas[n - 1];
  const hace = (k) => filas[n - 1 - k]?.a;
  const anio = u.f.slice(0, 4);
  const cierreAnioPrevio = [...filas].reverse().find((x) => x.f.slice(0, 4) < anio)?.a;
  const ult252 = filas.slice(-252);
  const max52 = Math.max(...ult252.map((x) => x.h));
  const min52 = Math.min(...ult252.map((x) => x.l));
  const rsEn = serieRS(filas, ref);
  const rs = rsEn(0);
  const dif = (k) => (rs != null && rsEn(k) != null ? rs - rsEn(k) : null);
  return {
    fecha: u.f,
    ultimo: +u.c.toFixed(2),
    rs, w1: dif(5), m1: dif(21),
    desdeApertura: pct(u.c, u.o),
    dia: pct(u.a, hace(1)),
    semana: pct(u.a, hace(5)),
    mes: pct(u.a, hace(21)),
    ytd: pct(u.a, cierreAnioPrevio),
    anual: pct(u.a, hace(252)),
    max52: +max52.toFixed(2), min52: +min52.toFixed(2),
    vsMax52: pct(u.c, max52),
    desdeMin52: pct(u.c, min52),
    serie: rsEn.linea,
  };
}

const todos = [
  cfg.referencia,
  ...cfg.sectores.flatMap((g) => g.etfs.map((e) => e[0])),
  ...cfg.paises.map((p) => p[0]),
];
console.log(`Descargando ${new Set(todos).size} ETF...`);
const hist = await descargar(todos);

const spy = hist[cfg.referencia];
if (!spy) throw new Error(`No hay datos de ${cfg.referencia}; no se puede calcular.`);
const ref = new Map(spy.map((x) => [x.f, x.a]));
const ultima = spy[spy.length - 1].f;

const sectores = cfg.sectores.map((g) => ({
  grupo: g.grupo,
  etfs: g.etfs.filter(([t]) => hist[t]).map(([t, nombre]) => ({ ticker: t, nombre, ...metricas(hist[t], ref) })),
})).filter((g) => g.etfs.length);

const paises = cfg.paises.filter(([t]) => hist[t])
  .map(([t, nombre]) => ({ ticker: t, nombre, ...metricas(hist[t], ref) }));
// la referencia no tiene fuerza relativa contra sí misma
for (const p of paises) if (p.ticker === cfg.referencia) { p.rs = null; p.w1 = null; p.m1 = null; }

const fechaTexto = new Intl.DateTimeFormat('es-ES', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
}).format(new Date(ultima + 'T12:00:00Z'));

const datos = {
  fecha: ultima, fechaTexto, referencia: cfg.referencia, ventana: VENTANA,
  generado: new Date().toISOString(), sectores, paises,
};

await fs.writeFile(path.join(DIR, 'datos.json'), JSON.stringify(datos));
const plantilla = await fs.readFile(path.join(DIR, 'plantilla.html'), 'utf8');
await fs.writeFile(
  path.join(DIR, 'index.html'),
  plantilla.replace('/*DATOS*/null', () => JSON.stringify(datos).replace(/</g, '\\u003c')),
);
const nSec = sectores.reduce((s, g) => s + g.etfs.length, 0);
console.log(`Listo: ${fechaTexto} · ${nSec} sectores · ${paises.length} países`);
