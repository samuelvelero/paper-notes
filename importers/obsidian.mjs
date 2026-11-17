#!/usr/bin/env node
/* ═══════════════ importers/obsidian.mjs — bóveda de Obsidian → samukis-notes ═══════════════

   Recorre una bóveda de Obsidian, convierte cada `.md` al dialecto de la app
   y lo crea por la API de PocketBase con TU cuenta de usuario (o como
   superusuario fijando el dueño, igual que el importador de iCloud).

   Qué hace con cada nota:
   - Título: el nombre del archivo. `index.md` toma el nombre de su carpeta;
     `Untitled N.md` toma su primera línea.
   - Frontmatter YAML: se quita; sus `tags` pasan a `#etiquetas` al final.
   - Carpetas: la ruta de la bóveda recortada a `--niveles` (2 por defecto),
     tras quitar los prefijos de `--quitar` (p. ej. `Proyectos`). Lo de la
     raíz queda suelto en "Notas".
   - Imágenes incrustadas (`![[foto.png]]`, `![](foto.png)`): se suben a
     `attachments` y se enlazan como `![foto](attachments/<id>)`. PDF, vídeo
     y demás se dejan anotados como adjunto pendiente.
   - `[[enlaces]]`: se reescriben al título que recibe la nota destino (sin
     ruta ni `#encabezado`; el alias se conserva). `![[otra nota]]` → enlace.
   - `client_updated` = fecha de modificación del archivo.

   Es idempotente: cada nota lleva `imported_from = obsidian:<ruta relativa>`;
   repetirlo actualiza solo las que cambiaron y no duplica. Las imágenes
   subidas se apuntan en `--estado` (por defecto `obsidian-subidos.json` en
   el directorio actual) para no repetirlas.

     NOTAS_URL=https://notes.samukis.xyz NOTAS_EMAIL=… NOTAS_PASSWORD=… \
       node importers/obsidian.mjs <bóveda> [--dry] [--limit N] [--niveles 2] \
         [--quitar Proyectos] [--excluir "tldraw,_Templates"] [--estado archivo.json]

   Por defecto se saltan `.obsidian`, `.trash`, las carpetas que empiezan por
   punto y las notas vacías. */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def; };
const VALUED = new Set(['--limit', '--niveles', '--quitar', '--excluir', '--estado']);
const vault = args.find((a, i) => !a.startsWith('--') && !VALUED.has(args[i - 1]));
const DRY = args.includes('--dry');
const LIMIT = +opt('limit', 0) || 0;
const NIVELES = Math.max(0, +opt('niveles', 2));
const QUITAR = opt('quitar', '').split(',').map(s => s.trim()).filter(Boolean);
const EXCLUIR = new Set(opt('excluir', '').split(',').map(s => s.trim()).filter(Boolean));
const ESTADO = opt('estado', 'obsidian-subidos.json');
const IS_MAIN = (process.argv[1] || '').replace(/\\/g, '/').endsWith('/obsidian.mjs');
if (IS_MAIN && !vault) { console.error('uso: node importers/obsidian.mjs <bóveda> [--dry] [--limit N] [--niveles 2] [--quitar A,B] [--excluir A,B] [--estado archivo]'); process.exit(2); }

const BASE = (process.env.NOTAS_URL || 'http://127.0.0.1:8093').replace(/\/+$/, '');
const EMAIL = process.env.NOTAS_EMAIL, PASS = process.env.NOTAS_PASSWORD;
const ADMIN_EMAIL = process.env.NOTAS_ADMIN_EMAIL, ADMIN_PASS = process.env.NOTAS_ADMIN_PASSWORD, OWNER = process.env.NOTAS_OWNER || '';

const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.heic': 'image/heic' };

/* ─── Puro (exportado para los tests) ─── */

/* Frontmatter → { tags, rest }. Solo entiende lo que hace falta: `tags` en
   lista YAML o en línea. */
export function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { tags: [], rest: text };
  const tags = []; let key = '';
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item) { if (key === 'tags' || key === 'tag') tags.push(item[1]); continue; }
    const kv = /^([^\s:][^:]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1].trim().toLowerCase();
    if ((key === 'tags' || key === 'tag') && kv[2].trim()) tags.push(...kv[2].replace(/^\[|\]$/g, '').split(','));
  }
  const clean = tags.map(t => t.trim().replace(/^["'#]+|["']+$/g, '').replace(/\s+/g, '-')).filter(Boolean);
  return { tags: clean, rest: text.slice(m[0].length) };
}

/* Carpeta destino ("A / B") de una ruta relativa con `/`. */
export function folderFor(rel, { niveles = 2, quitar = [] } = {}) {
  let parts = rel.split('/').slice(0, -1);
  while (parts.length && quitar.includes(parts[0])) parts = parts.slice(1);
  return parts.slice(0, niveles).join(' / ');
}

/* Título de la nota a partir de su ruta y su cuerpo (ya sin frontmatter). */
export function titleFor(rel, body) {
  const parts = rel.split('/');
  const stem = parts[parts.length - 1].replace(/\.md$/i, '').trim();
  if (/^index$/i.test(stem) && parts.length > 1) return parts[parts.length - 2].replace(/^\d+\.\s*/, '').trim();
  if (/^(untitled|sin título)( \d+)?$/i.test(stem)) {
    const first = (body.split('\n').find(l => l.trim()) || stem).replace(/^#+\s*/, '').replace(/[*_`>\[\]]/g, '').trim();
    return first.length > 60 ? first.slice(0, 60).replace(/\s+\S*$/, '') + '…' : first;
  }
  return stem;
}

/* Reescribe incrustaciones y enlaces. `resolve(nombre)` devuelve
   { kind: 'image', id } | { kind: 'file' } | { kind: 'note', title } | null. */
export function convertBody(body, resolve) {
  const ownLine = s => `\n\n${s}\n\n`;
  const attach = (target, alt) => {
    const r = resolve(target);
    const name = target.split('/').pop();
    if (r && r.kind === 'image' && r.id) return ownLine(`![${(alt || name.replace(/\.[^.]+$/, '')).replace(/[\[\]()]/g, '')}](attachments/${r.id})`);
    if (r && r.kind === 'note') return `[[${r.title}]]`;
    return `*📎 Adjunto en Obsidian: ${name}*`;
  };
  let out = body
    // ![[archivo.png|300]]  ![[otra nota]]  ![[nota#sección]]
    .replace(/!\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g, (_, t) => attach(t.trim(), ''))
    // ![alt](archivo local.png) — las URL externas se quedan
    .replace(/!\[([^\]]*)\]\((?!https?:|attachments\/)(<[^>]+>|[^)]+)\)/g, (_, alt, t) => attach(decodeURIComponent(t.replace(/^<|>$/g, '').trim()), alt))
    // [[nota]]  [[carpeta/nota#sección|alias]]
    .replace(/(?<!!)\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g, (m, t, _h, alias) => {
      const r = resolve(t.trim());
      const title = r && r.kind === 'note' ? r.title : t.trim().split('/').pop().replace(/\.md$/i, '');
      return `[[${title}${alias || ''}]]`;
    });
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/* Dimensiones de PNG / JPEG / GIF (0 si no las sabe). */
export function imageSize(buf) {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (buf.length > 10 && buf.toString('latin1', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const mk = buf[i + 1], len = buf.readUInt16BE(i + 2);
        if (mk >= 0xc0 && mk <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mk)) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
  } catch (_) {}
  return { width: 0, height: 0 };
}

/* ─── Bóveda ─── */
function walk(root) {
  const out = [];
  (function rec(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || EXCLUIR.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) rec(full); else out.push(full);
    }
  })(root);
  return out;
}

/* ─── PocketBase ─── */
let token = '';
async function api(method, p, body) {
  const isFD = body instanceof FormData;
  const r = await fetch(BASE + p, { method, headers: { ...(isFD ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: token } : {}) }, body: isFD ? body : body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${d.message || ''} ${d.data ? JSON.stringify(d.data) : ''}`);
  return d;
}
async function listAll(col, filter, fields) {
  let page = 1, out = [];
  for (;;) {
    const d = await api('GET', `/api/collections/${col}/records?page=${page}&perPage=500&skipTotal=1${filter ? '&filter=' + encodeURIComponent(filter) : ''}${fields ? '&fields=' + encodeURIComponent(fields) : ''}`);
    out = out.concat(d.items || []);
    if (!d.items || d.items.length < 500) break;
    page++;
  }
  return out;
}

async function main() {
  const root = path.resolve(vault);
  const files = walk(root);
  const rel = f => path.relative(root, f).split(path.sep).join('/');

  /* Índice por nombre para resolver `[[…]]` y `![[…]]` como Obsidian: por
     ruta exacta, por ruta sin extensión o por nombre de archivo. */
  const byName = new Map();
  const add = (k, f) => { k = k.toLowerCase(); if (!byName.has(k)) byName.set(k, f); };
  for (const f of files) {
    const r = rel(f);
    add(r, f); add(r.replace(/\.md$/i, ''), f);
    add(path.basename(f), f); add(path.basename(f).replace(/\.md$/i, ''), f);
  }
  const find = t => byName.get(t.toLowerCase()) || byName.get(t.toLowerCase().replace(/^\.?\//, '')) || null;

  /* Notas */
  let notes = [];
  for (const f of files.filter(f => /\.md$/i.test(f))) {
    const r = rel(f);
    const raw = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    const { tags, rest } = splitFrontmatter(raw);
    if (!rest.trim()) continue;
    notes.push({ file: f, rel: r, tags, src: rest, title: titleFor(r, rest), folder: folderFor(r, { niveles: NIVELES, quitar: QUITAR }), mtime: fs.statSync(f).mtime.toISOString() });
  }
  /* Títulos repetidos: se desempatan con la carpeta. */
  const seen = new Map();
  for (const n of notes) seen.set(n.title.toLowerCase(), (seen.get(n.title.toLowerCase()) || 0) + 1);
  for (const n of notes) if (seen.get(n.title.toLowerCase()) > 1 && n.folder) n.title = `${n.title} (${n.folder.split(' / ').pop()})`;
  const titleOf = new Map(notes.map(n => [n.file, n.title]));
  if (LIMIT) notes = notes.slice(0, LIMIT);

  const estadoPath = path.resolve(ESTADO);
  const SUBIDOS = fs.existsSync(estadoPath) ? JSON.parse(fs.readFileSync(estadoPath, 'utf8')) : {};   // ruta de imagen → id del adjunto
  const resolver = (n, ids) => t => {
    const f = find(t) || find(path.posix.join(path.posix.dirname(n.rel), t));
    if (!f) return null;
    if (/\.md$/i.test(f)) return { kind: 'note', title: titleOf.get(f) || path.basename(f, '.md') };
    if (IMG[path.extname(f).toLowerCase()]) return { kind: 'image', id: ids ? ids[rel(f)] : null, file: f };
    return { kind: 'file' };
  };
  const imagesOf = n => { const set = new Set(); convertBody(n.src, t => { const r = resolver(n, null)(t); if (r && r.kind === 'image') set.add(r.file); return r; }); return [...set]; };
  const toBody = (n, ids) => {
    let b = convertBody(n.src, resolver(n, ids));
    if (b.split('\n')[0].replace(/^#\s+/, '').trim() === n.title && /^#\s/.test(b)) b = b.split('\n').slice(1).join('\n').trim();
    if (n.tags.length) {
      const missing = n.tags.filter(t => !new RegExp('(^|\\s)#' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)', 'i').test(b));
      if (missing.length) b += '\n\n' + missing.map(t => '#' + t).join(' ');
    }
    return `# ${n.title}\n\n${b}`.trim() + '\n';
  };
  const keyOf = n => { const k = 'obsidian:' + n.rel; return k.length <= 200 ? k : 'obsidian:#' + crypto.createHash('sha1').update(n.rel).digest('hex'); };

  const conImg = notes.filter(n => imagesOf(n).length);
  console.log(`${notes.length} notas en ${root} · ${new Set(notes.map(n => n.folder)).size} carpetas destino · ${conImg.length} con imágenes (${new Set(conImg.flatMap(imagesOf)).size} imágenes)`);
  if (DRY) {
    const byFolder = {};
    for (const n of notes) (byFolder[n.folder || '(Notas)'] ||= []).push(n.title);
    for (const [f, ts] of Object.entries(byFolder).sort()) console.log(`\n${f} (${ts.length})\n  ` + ts.join('\n  '));
    for (const n of notes.slice(0, 3)) console.log('\n────', n.rel, '\n' + toBody(n, {}).slice(0, 600));
    return;
  }

  let ownerField = {};
  if (ADMIN_EMAIL && ADMIN_PASS && OWNER) {
    token = (await api('POST', '/api/collections/_superusers/auth-with-password', { identity: ADMIN_EMAIL, password: ADMIN_PASS })).token;
    ownerField = { owner: OWNER };
  } else {
    if (!EMAIL || !PASS) { console.error('faltan NOTAS_EMAIL / NOTAS_PASSWORD (o NOTAS_ADMIN_EMAIL / NOTAS_ADMIN_PASSWORD / NOTAS_OWNER)'); process.exit(2); }
    token = (await api('POST', '/api/collections/users/auth-with-password', { identity: EMAIL, password: PASS })).token;
  }
  const ownerFilter = OWNER ? `owner = '${OWNER}'` : '';

  const folders = await listAll('folders', ownerFilter);
  const byPath = new Map();
  const pathOf = f => { const parts = []; let cur = f, g = 0; while (cur && g++ < 50) { parts.unshift(cur.name); cur = cur.parent ? folders.find(x => x.id === cur.parent) : null; } return parts.join(' / '); };
  folders.forEach(f => byPath.set(pathOf(f), f));
  async function ensureFolder(p) {
    if (!p) return '';
    if (byPath.has(p)) return byPath.get(p).id;
    const parts = p.split(' / ');
    const parent = parts.length > 1 ? await ensureFolder(parts.slice(0, -1).join(' / ')) : '';
    const rec = await api('POST', '/api/collections/folders/records', { ...ownerField, name: parts[parts.length - 1], parent, order: '' });
    folders.push(rec); byPath.set(p, rec);
    console.log('  carpeta nueva:', p);
    return rec.id;
  }

  /* Las que están en la papelera no cuentan: si se tiró una copia, se
     actualiza la viva, no la tirada. */
  const existing = new Map((await listAll('notes', "imported_from ~ 'obsidian:' && trashed_at = ''" + (ownerFilter ? ' && ' + ownerFilter : ''), 'id,imported_from,body,version')).map(n => [n.imported_from, n]));
  let creadas = 0, actualizadas = 0, iguales = 0, fallos = 0, imagenes = 0;
  for (const n of notes) {
    const key = keyOf(n);
    try {
      const folder = await ensureFolder(n.folder);
      const common = { ...ownerField, folder, client_updated: n.mtime, device: 'importador-obsidian', imported_from: key };
      let rec = existing.get(key);
      let body = toBody(n, SUBIDOS);
      if (rec) {
        if (rec.body === body) iguales++;
        else { rec = await api('PATCH', `/api/collections/notes/records/${rec.id}`, { ...common, body, base_version: rec.version }); actualizadas++; }
      } else {
        rec = await api('POST', '/api/collections/notes/records', { ...common, body });
        creadas++;
      }
      /* imágenes: se suben con la nota ya creada y se enlazan en una segunda pasada */
      let nuevas = 0;
      for (const f of imagesOf(n)) {
        const k = rel(f);
        if (SUBIDOS[k]) continue;
        const buf = fs.readFileSync(f), { width, height } = imageSize(buf);
        const fd = new FormData();
        if (OWNER) fd.append('owner', OWNER);
        fd.append('note', rec.id); fd.append('kind', 'image'); fd.append('width', String(width)); fd.append('height', String(height));
        fd.append('file', new Blob([buf], { type: IMG[path.extname(f).toLowerCase()] }), path.basename(f));
        SUBIDOS[k] = (await api('POST', '/api/collections/attachments/records', fd)).id;
        fs.writeFileSync(estadoPath, JSON.stringify(SUBIDOS, null, 1));
        nuevas++;
      }
      if (nuevas) {
        imagenes += nuevas;
        body = toBody(n, SUBIDOS);
        if (body !== rec.body) await api('PATCH', `/api/collections/notes/records/${rec.id}`, { ...common, body, base_version: rec.version });
      }
    } catch (e) { fallos++; console.error('✘', n.rel, e.message); }
  }
  console.log(`\ncreadas ${creadas} · actualizadas ${actualizadas} · sin cambios ${iguales} · fallos ${fallos}` + (imagenes ? ` · ${imagenes} imágenes subidas` : ''));
}
if (IS_MAIN) main().catch(e => { console.error(e); process.exit(1); });
