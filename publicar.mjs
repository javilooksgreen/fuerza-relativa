// Saca una imagen de cada pestaña y lo publica todo en el canal de Discord.
// Uso: node publicar.mjs            (publica)
//      node publicar.mjs --prueba   (solo crea las imágenes en ./imagenes, no envía nada)
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PRUEBA = process.argv.includes('--prueba');

const NAVEGADOR = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((r) => r && existsSync(r));
if (!NAVEGADOR) throw new Error('No encuentro Edge ni Chrome para sacar las imágenes.');

const D = JSON.parse(await fs.readFile(path.join(DIR, 'datos.json'), 'utf8'));
const etfs = D.sectores.flatMap((g) => g.etfs);

// En el horario automático no se publica una sesión que aún no ha cerrado (16:00 de Nueva York).
if (process.env.SOLO_CIERRES) {
  const ny = (opciones) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', ...opciones }).format(new Date());
  const hoyNY = ny({});
  const horaNY = ny({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (D.fecha === hoyNY && horaNY < '16:05') {
    console.log(`La sesión del ${D.fecha} sigue abierta (${horaNY} en Nueva York). No se publica.`);
    process.exit(0);
  }
}

const vistas = [
  { id: 'mapa', ancho: 1200 }, { id: 'sectores', ancho: 1300 },
  { id: 'resumen', ancho: 1300 }, { id: 'paises', ancho: 1300 },
];

const carpeta = path.join(DIR, 'imagenes');
await fs.mkdir(carpeta, { recursive: true });
const pagina = pathToFileURL(path.join(DIR, 'index.html')).href;

const navegador = await puppeteer.launch({
  executablePath: NAVEGADOR, headless: true,
  args: process.env.CI ? ['--no-sandbox'] : [],
});
try {
  for (const v of vistas) {
    v.archivo = path.join(carpeta, `${v.id}.png`);
    const hoja = await navegador.newPage();
    await hoja.setViewport({ width: v.ancho, height: 800, deviceScaleFactor: 1.5 });
    await hoja.goto(`${pagina}#${v.id}`, { waitUntil: 'load' });
    await hoja.screenshot({ path: v.archivo, fullPage: true });
    await hoja.close();
  }
} finally {
  await navegador.close();
}
console.log(`Imágenes creadas en ${carpeta}`);
if (PRUEBA) process.exit(0);

// ---- webhook (.env de esta carpeta: DISCORD_WEBHOOK=https://discord.com/api/webhooks/...)
const env = existsSync(path.join(DIR, '.env')) ? await fs.readFile(path.join(DIR, '.env'), 'utf8') : '';
const webhook = (process.env.DISCORD_WEBHOOK || env.match(/^\s*DISCORD_WEBHOOK\s*=\s*(\S+)/m)?.[1] || '')
  .replace(/^﻿/, '').trim();
if (!webhook || !/^https:\/\/(\w+\.)?discord(app)?\.com\/api\/webhooks\//.test(webhook)) {
  throw new Error('Falta el webhook: pega la dirección en fuerza-relativa/.env, tras DISCORD_WEBHOOK=');
}

const orden = [...etfs].filter((e) => e.rs != null).sort((a, b) => b.rs - a.rs || b.dia - a.dia);
const linea = (e) => `**${e.ticker}** ${e.nombre} · RS ${e.rs}% · ${e.dia > 0 ? '+' : ''}${e.dia.toFixed(2)}%`;
const fuertes = orden.slice(0, 5).map(linea).join('\n');
const debiles = orden.slice(-5).reverse().map(linea).join('\n');
const paisesTop = [...D.paises].filter((p) => p.rs != null).sort((a, b) => b.rs - a.rs || b.dia - a.dia)
  .slice(0, 5).map((p) => `**${p.nombre}** (${p.ticker}) · RS ${p.rs}%`).join('\n');

// Con web publicada (PAGINA_URL): resumen, mapa, ranking y enlace.
// Sin web: las cuatro imágenes y el HTML del día adjunto.
const web = /^https:\/\/\S+$/.test(process.env.PAGINA_URL || '') ? process.env.PAGINA_URL : null;
const pie = web
  ? `### [Abrir la herramienta completa](${web})\n-# Tablas ordenables, mapa interactivo y países. Contenido educativo, no es asesoramiento.`
  : '-# Descarga el archivo HTML para ver las tablas completas y ordenarlas. Contenido educativo, no es asesoramiento.';

const mensaje = {
  username: 'Fuerza relativa',
  content: `## Fuerza relativa · cierre del ${D.fechaTexto}\n`
    + `**Más fuertes**\n${fuertes}\n\n**Más débiles**\n${debiles}\n\n**Países más fuertes**\n${paisesTop}\n\n${pie}`,
  flags: 4, // sin vista previa automática del enlace
};

const form = new FormData();
form.append('payload_json', JSON.stringify(mensaje));
let i = 0;
for (const v of web ? vistas.filter((x) => ['mapa', 'sectores'].includes(x.id)) : vistas) {
  form.append(`files[${i++}]`, new Blob([await fs.readFile(v.archivo)], { type: 'image/png' }), `${v.id}.png`);
}
if (!web) {
  form.append(`files[${i}]`, new Blob([await fs.readFile(path.join(DIR, 'index.html'))], { type: 'text/html' }),
    `fuerza-relativa-${D.fecha}.html`);
}

if (process.env.SIMULACRO) {
  console.log('Simulacro: mensaje preparado, no se envía.');
} else {
  const r = await fetch(webhook, { method: 'POST', body: form });
  if (!r.ok) throw new Error(`Discord respondió ${r.status}: ${await r.text()}`);
}
await fs.writeFile(path.join(DIR, '.avisado'), D.fecha); // marca de «este cierre ya se avisó»
console.log('Publicado en Discord.');
