#!/usr/bin/env node
/**
 * mule-integration-map.mjs
 * --------------------------------------------------------------------------
 * Scans a MuleSoft (Mule 3.x) application's flow XMLs and identifies, FROM THE CONFIG:
 *   1. internal dependencies on other flows/services  (flow-ref, vm:/jms: to sibling flows)
 *   2. target endpoints it interacts with             (db, http:request, jms/smtp/file outbound, brokers)
 *   3. trigger points                                 (http:listener, *:inbound-endpoint, poll)
 *
 * Emits:  <out>/integration-map.json
 *         <out>/integration-diagram.dot
 *         <out>/integration-diagram.svg + .png   (if GraphViz `dot` is available)
 *
 * Usage:  node mule-integration-map.mjs <mule-app-path> [out-dir]
 *   <mule-app-path> = a module dir (looks for src/main/app/*.xml) or a folder of Mule XMLs.
 * No third-party deps — Node 18+ only. Heuristic regex parse (no XML lib).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(process.argv[2] || '.');
const outDir = path.resolve(process.argv[3] || path.join(root, 'mule-integration-reports'));
fs.mkdirSync(outDir, { recursive: true });

/* ---------- locate flow XMLs ---------- */
const walk = (dir, acc = []) => {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['target', 'build', 'node_modules', '.git'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith('.xml')) acc.push(p);
  }
  return acc;
};
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const stripComments = s => s.replace(/<!--[\s\S]*?-->/g, '');
// a Mule config has a <mule ...> root and at least one flow or connector
const xmls = walk(path.join(root, 'src', 'main', 'app')).length
  ? walk(path.join(root, 'src', 'main', 'app'))
  : walk(root).filter(f => /<mule[\s>]/.test(read(f)));
const muleFiles = xmls.filter(f => /<mule[\s>]/.test(read(f)));

if (!muleFiles.length) { console.error('No Mule flow XML found under ' + root); process.exit(1); }

const rel = f => path.relative(root, f).replace(/\\/g, '/');
// match `name="..."` but NOT when it's a suffix like `doc:name=` or `config-name=`
const attr = (tag, name) => (tag.match(new RegExp(`(?<![\\w:-])${name}="([^"]*)"`)) || [])[1];

/* ---------- pass 1: global connector / endpoint configs ---------- */
const httpListenerPort = {};   // config name -> port
const httpRequestHostPort = {}; // config name -> {host, port}
const jmsBroker = {};          // connector name -> brokerURL
const dbDataSource = {};       // db config name -> datasource bean id
const dsUrl = {};              // bean id -> jdbc url
for (const f of muleFiles) {
  const src = stripComments(read(f));
  for (const m of src.matchAll(/<http:listener-config\b[^>]*>/g)) { const n = attr(m[0], 'name'); if (n) httpListenerPort[n] = attr(m[0], 'port') || '?'; }
  for (const m of src.matchAll(/<http:request-config\b[^>]*>/g)) { const n = attr(m[0], 'name'); if (n) httpRequestHostPort[n] = { host: attr(m[0], 'host'), port: attr(m[0], 'port') }; }
  for (const m of src.matchAll(/<jms:[a-z-]*connector\b[^>]*>/g)) { const n = attr(m[0], 'name'); if (n) jmsBroker[n] = attr(m[0], 'brokerURL') || 'default (tcp://localhost:61616)'; }
  for (const m of src.matchAll(/<db:[a-z-]*config\b[^>]*>/g)) { const n = attr(m[0], 'name'); if (n) dbDataSource[n] = attr(m[0], 'dataSource-ref'); }
  for (const m of src.matchAll(/<spring:bean\b[^>]*>[\s\S]*?<\/spring:bean>/g)) {
    const id = attr(m[0], 'id'); const url = (m[0].match(/name="url"\s+value="([^"]*)"/) || m[0].match(/"url"\s+value="([^"]*)"/) || [])[1];
    if (id && url) dsUrl[id] = url;
  }
}
const dbUrlFor = cfg => dsUrl[dbDataSource[cfg]] || dbDataSource[cfg] || '(datasource)';

/* ---------- pass 2: per-flow scan ---------- */
const triggers = [], internalDeps = [], endpoints = [];
const flows = [];
const isHook = s => /webhook|hook|callback/i.test(s || '');
const internalHost = h => !h || /^(0\.0\.0\.0|localhost|127\.0\.0\.1)$/.test(h) || !h.includes('.');

for (const f of muleFiles) {
  const src = stripComments(read(f));
  for (const fm of src.matchAll(/<(sub-)?flow\b[^>]*\bname="([^"]+)"[^>]*>([\s\S]*?)<\/\1?flow>/g)) {
    const flow = fm[2], body = fm[3];
    flows.push(flow);

    // --- triggers ---
    for (const m of body.matchAll(/<http:listener\b[^>]*>/g)) {
      const p = attr(m[0], 'path'), cfg = attr(m[0], 'config-ref'), meth = attr(m[0], 'allowedMethods') || 'ANY';
      const port = httpListenerPort[cfg] || '?'; const full = `${meth} :${port}/${p || ''}`.replace(/\/+$/,'');
      triggers.push({ type: isHook(p) ? 'Webhook' : 'HTTP', detail: full, flow, file: rel(f) });
    }
    for (const m of body.matchAll(/<(\w+):inbound-endpoint\b[^>]*>/g)) {
      const ns = m[1], q = attr(m[0], 'queue'), pth = attr(m[0], 'path'), ch = attr(m[0], 'channel');
      const kind = { jms: 'JMS', vm: 'VM', file: 'File', ftp: 'File', sftp: 'File', smtp: 'Email', pop3: 'Email', imap: 'Email', ajax: 'HTTP/Ajax' }[ns] || ns.toUpperCase();
      triggers.push({ type: kind, detail: q ? `queue ${q}` : ch ? `channel ${ch}` : pth ? `path ${pth}` : ns, flow, file: rel(f) });
    }
    if (/<poll\b/.test(body)) triggers.push({ type: 'Scheduler', detail: 'poll', flow, file: rel(f) });

    // --- internal deps (sibling flows) ---
    for (const m of body.matchAll(/<flow-ref\b[^>]*>/g)) { const n = attr(m[0], 'name'); if (n) internalDeps.push({ target: n, via: 'flow-ref', detail: 'sub-flow call', flow, file: rel(f) }); }
    for (const m of body.matchAll(/<vm:outbound-endpoint\b[^>]*>/g)) { const p = attr(m[0], 'path'); internalDeps.push({ target: p ? `${p} (VM)` : 'VM', via: 'VM', detail: attr(m[0], 'exchange-pattern') || '', flow, file: rel(f) }); }

    // --- target endpoints ---
    for (const m of body.matchAll(/<jms:outbound-endpoint\b[^>]*>/g)) {
      const q = attr(m[0], 'queue'), c = attr(m[0], 'connector-ref');
      endpoints.push({ target: jmsBroker[c] || 'ActiveMQ broker', kind: 'JMS', endpoint: `queue ${q || '?'}`, flow, file: rel(f) });
    }
    for (const m of body.matchAll(/<db:(insert|select|update|delete|execute-ddl|execute-script|stored-procedure|bulk-execute)\b[^>]*>/g)) {
      const c = attr(m[0], 'config-ref'); endpoints.push({ target: dbUrlFor(c), kind: 'Database', endpoint: m[1], flow, file: rel(f) });
    }
    for (const m of body.matchAll(/<http:request\b[^>]*>/g)) {
      const cfg = attr(m[0], 'config-ref'), pth = attr(m[0], 'path'), meth = attr(m[0], 'method') || 'GET';
      const rc = httpRequestHostPort[cfg] || {}; const host = attr(m[0], 'host') || rc.host; const port = attr(m[0], 'port') || rc.port;
      const ext = !internalHost(host);
      endpoints.push({ target: `${host || 'localhost'}${port ? ':' + port : ''}`, kind: ext ? 'HTTP (external)' : 'HTTP (internal)', endpoint: `${meth} /${pth || ''}`, flow, file: rel(f) });
    }
    for (const m of body.matchAll(/<smtp:outbound-endpoint\b[^>]*>/g)) endpoints.push({ target: attr(m[0], 'host') || 'SMTP', kind: 'Email', endpoint: 'smtp send', flow, file: rel(f) });
    for (const m of body.matchAll(/<(?:file|ftp|sftp):outbound-endpoint\b[^>]*>/g)) endpoints.push({ target: attr(m[0], 'path') || 'file', kind: 'File', endpoint: 'write', flow, file: rel(f) });
  }
}

/* ---------- model ---------- */
const dedup = a => [...new Map(a.map(o => [JSON.stringify(o), o])).values()];
const app = path.basename(root);
const model = {
  app, flows: [...new Set(flows)],
  triggerPoints: dedup(triggers),
  internalDependencies: dedup(internalDeps),
  targetEndpoints: dedup(endpoints),
};
fs.writeFileSync(path.join(outDir, 'integration-map.json'), JSON.stringify(model, null, 2));

/* ---------- DOT (same styling as the Spring integration diagram) ---------- */
const esc = s => String(s).replace(/"/g, '\\"');
let dot = `digraph mule {
  rankdir=LR; labelloc="t"; fontsize=14; fontname="Helvetica";
  label="${esc(app)} — Mule integration map (triggers, internal flow deps & target endpoints)";
  node [fontname="Helvetica", fontsize=10];
  svc [label="${esc(app)}\\n(${model.flows.length} flows)", shape=box3d, style=filled, fillcolor="#ffcdd2", fontsize=12];
`;
const tg = dedup(model.triggerPoints.map(t => ({ type: t.type, detail: t.detail })));
tg.forEach((t, i) => { dot += `  t${i} [label="${esc(t.type)}\\n${esc(t.detail)}", shape=cds, style=filled, fillcolor="#ffe0b2"];\n  t${i} -> svc [label="${esc(t.type)}"];\n`; });
const idp = dedup(model.internalDependencies.map(d => ({ target: d.target, via: d.via })));
idp.forEach((d, i) => { dot += `  i${i} [label="${esc(d.target)}", shape=component, style=filled, fillcolor="#c8e6c9"];\n  svc -> i${i} [color="#2e7d32", penwidth=2, label="${esc(d.via)}"];\n`; });
const ep = dedup(model.targetEndpoints.map(e => ({ target: e.target, kind: e.kind })));
ep.forEach((e, i) => { const shape = /Database/.test(e.kind) ? 'cylinder' : 'box'; dot += `  e${i} [label="${esc(e.target)}\\n${esc(e.kind)}", shape=${shape}, style=filled, fillcolor="#bbdefb"];\n  svc -> e${i} [color="#1565c0", label="${esc(e.kind)}"];\n`; });
dot += '}\n';
const dotPath = path.join(outDir, 'integration-diagram.dot');
fs.writeFileSync(dotPath, dot);

/* ---------- render ---------- */
const findDot = () => { for (const c of ['dot', 'C:/Program Files/Graphviz/bin/dot.exe', 'C:/Program Files (x86)/Graphviz/bin/dot.exe', '/usr/bin/dot', '/opt/homebrew/bin/dot']) { try { execFileSync(c, ['-V'], { stdio: 'ignore' }); return c; } catch {} } return null; };
const dotBin = findDot(); const rendered = [];
if (dotBin) for (const fmt of ['svg', 'png']) { const o = path.join(outDir, `integration-diagram.${fmt}`); execFileSync(dotBin, [`-T${fmt}`, ...(fmt === 'png' ? ['-Gdpi=130'] : []), dotPath, '-o', o]); rendered.push(o); }

/* ---------- report ---------- */
console.log(`Mule app: ${app}  (${model.flows.length} flows: ${model.flows.join(', ')})`);
console.log(`\nTrigger points: ${tg.length}`); model.triggerPoints.forEach(t => console.log(`  • ${t.type}: ${t.detail}   [${t.flow}]`));
console.log(`\nInternal flow/service dependencies: ${idp.length}`); model.internalDependencies.forEach(d => console.log(`  • ${d.target}  [${d.via}]   (${d.flow})`));
console.log(`\nTarget endpoints: ${ep.length}`); model.targetEndpoints.forEach(e => console.log(`  • ${e.target}  [${e.kind}]  ${e.endpoint}   (${e.flow})`));
console.log(`\nWrote: ${path.relative(root, path.join(outDir, 'integration-map.json'))}`);
console.log(`Wrote: ${path.relative(root, dotPath)}`);
rendered.forEach(r => console.log(`Wrote: ${path.relative(root, r)}`));
if (!dotBin) console.log('GraphViz `dot` not found — .dot emitted; install GraphViz to render SVG/PNG.');
