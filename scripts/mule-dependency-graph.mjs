#!/usr/bin/env node
/**
 * mule-dependency-graph.mjs
 * --------------------------------------------------------------------------
 * Produces a dependency TREE + GRAPH for a single MuleSoft (Mule 3.x) Maven module,
 * WITHOUT building the Mule app.
 *
 * Why a standalone pom: Mule example modules use `packaging=mule` and inherit a rotted
 * `mule-app-maven-plugin` build EXTENSION from their aggregator parent. Because Maven loads
 * build extensions while reading the project model, `mvn dependency:tree` fails for every
 * module. The underlying Mule CE artifacts ARE still served by repository.mulesoft.org, so we
 * resolve a real transitive tree by generating a self-contained pom that:
 *   - sets packaging=jar  (no `mule` packaging → no extension needed)
 *   - drops the <parent>  (the broken extension lives there)
 *   - inlines properties (mule.version, etc.) resolved from the aggregator root
 *   - adds Maven Central + the mulesoft public repo
 *   - copies the module's own declared <dependencies>
 *
 * Emits:  <out>/analysis-pom.xml
 *         <out>/dependency-tree.txt
 *         <out>/dependency-graph.dot         (raw maven dot, top-down)
 *         <out>/dependency-graph-lr.dot/.svg/.png   (readable left-to-right, root highlighted)
 *
 * Usage:  node mule-dependency-graph.mjs <module-path> [out-dir]
 *   ...or scan a remote repo directly (shallow/sparse clone into a temp dir, auto-cleaned):
 *         node mule-dependency-graph.mjs --git <url> [--module <subpath>] [--ref <branch>] [--out <dir>] [--keep]
 *   (In CI/CD you do NOT need --git — point at the already-checked-out workspace path.)
 * No third-party deps — Node 18+. Requires `mvn` on PATH (+ `git` for --git mode); GraphViz `dot` optional.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

const read = f => fs.readFileSync(f, 'utf8');

/* ---------- resolve the module path (positional OR --git remote) ---------- */
const argv = process.argv.slice(2);
let modPath, outDir, tmpClone = null, keepClone = false;

const listPomDirs = base => {                  // dirs (relative) that contain a pom.xml — for error hints
  const acc = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'target') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (fs.existsSync(path.join(p, 'pom.xml'))) acc.push(path.relative(base, p) || '.'); walk(p, depth + 1); }
    }
  };
  if (fs.existsSync(path.join(base, 'pom.xml'))) acc.push('.');
  try { walk(base, 0); } catch {}
  return acc;
};

if (argv[0] && argv[0].startsWith('--')) {
  // flag mode
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep') { keepClone = true; continue; }
    if (a.startsWith('--')) { flags[a.slice(2)] = argv[i + 1]; i++; }
  }
  if (!flags.git) { console.error('Usage: --git <url> [--module <subpath>] [--ref <branch>] [--out <dir>] [--keep]'); process.exit(1); }
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); }
  catch { console.error('`git` not found on PATH — required for --git mode.'); process.exit(1); }

  tmpClone = fs.mkdtempSync(path.join(os.tmpdir(), 'muledg-'));
  const refArgs = flags.ref ? ['--branch', flags.ref] : [];
  console.log(`Cloning ${flags.git}${flags.ref ? ` @ ${flags.ref}` : ''} (shallow${flags.module ? ', sparse' : ''}) …`);
  try {
    if (flags.module) {
      // sparse + shallow: avoids long-path checkout failures for sibling modules; cone mode keeps the root pom
      execFileSync('git', ['clone', '--depth', '1', '--sparse', '-c', 'core.longpaths=true', ...refArgs, flags.git, tmpClone], { stdio: 'inherit' });
      execFileSync('git', ['-C', tmpClone, 'sparse-checkout', 'set', flags.module], { stdio: 'inherit' });
    } else {
      execFileSync('git', ['clone', '--depth', '1', '-c', 'core.longpaths=true', ...refArgs, flags.git, tmpClone], { stdio: 'inherit' });
    }
  } catch (e) { console.error('git clone failed: ' + (e.message || e)); fs.rmSync(tmpClone, { recursive: true, force: true, maxRetries: 3 }); process.exit(1); }

  modPath = flags.module ? path.join(tmpClone, flags.module) : tmpClone;
  if (!fs.existsSync(path.join(modPath, 'pom.xml'))) {
    // list pom-bearing dirs from the git TREE (works even though sparse checkout didn't materialize siblings)
    let found = [];
    try {
      found = execFileSync('git', ['-C', tmpClone, 'ls-tree', '-r', '--name-only', 'HEAD'], { encoding: 'utf8' })
        .split('\n').filter(l => l.endsWith('pom.xml')).map(l => path.posix.dirname(l)).filter(d => d !== '.');
    } catch { found = listPomDirs(tmpClone); }
    console.error(`No pom.xml at ${flags.module ? `--module ${flags.module}` : 'repo root'}.`);
    if (found.length) console.error('Modules with a pom.xml (use one as --module):\n  ' + found.join('\n  '));
    fs.rmSync(tmpClone, { recursive: true, force: true, maxRetries: 3 });
    process.exit(1);
  }
  // reports must live OUTSIDE the temp clone (it gets deleted)
  outDir = path.resolve(flags.out || path.join(process.cwd(), 'mule-dependency-reports'));
} else {
  // positional mode (unchanged)
  modPath = path.resolve(argv[0] || '.');
  if (!fs.existsSync(path.join(modPath, 'pom.xml'))) { console.error('No pom.xml at ' + modPath); process.exit(1); }
  outDir = path.resolve(argv[1] || path.join(modPath, 'mule-dependency-reports'));
}

const cleanup = () => { if (tmpClone && !keepClone) { try { fs.rmSync(tmpClone, { recursive: true, force: true, maxRetries: 3 }); } catch {} } };
process.on('exit', cleanup);

const modPom = path.join(modPath, 'pom.xml');
fs.mkdirSync(outDir, { recursive: true });

/* ---------- parse the module pom ---------- */
const pom = read(modPom);
const tag = (s, t) => (s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1];
const block = (s, t) => (s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || '';
const gid = tag(pom, 'groupId') || 'org.example';
const aid = tag(pom, 'artifactId') || path.basename(modPath);
const ver = tag(pom, 'version') || tag(block(pom, 'parent'), 'version') || '1.0.0';

const depsBlock = block(pom, 'dependencies');
const deps = [...depsBlock.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)].map(m => ({
  groupId: tag(m[1], 'groupId'), artifactId: tag(m[1], 'artifactId'),
  version: tag(m[1], 'version'), scope: tag(m[1], 'scope'),
}));

/* ---------- resolve ${...} from the aggregator root properties ---------- */
const props = {};
let dir = modPath;
for (let i = 0; i < 6; i++) {                 // walk up looking for the packaging=pom aggregator
  const p = path.join(dir, 'pom.xml');
  if (fs.existsSync(p)) {
    const txt = read(p);
    const pb = block(txt, 'properties');
    for (const m of pb.matchAll(/<([\w.\-]+)>([^<]*)<\/\1>/g)) if (!(m[1] in props)) props[m[1]] = m[2];
  }
  const up = path.dirname(dir); if (up === dir) break; dir = up;
}
if (!props['mule.version']) props['mule.version'] = '3.8.0';   // sane default for these examples
const resolve = v => (v || '').replace(/\$\{([\w.\-]+)\}/g, (_, k) => props[k] ?? `\${${k}}`);

/* ---------- generate the standalone analysis pom ---------- */
const depXml = deps.map(d => `        <dependency>
            <groupId>${d.groupId}</groupId>
            <artifactId>${d.artifactId}</artifactId>${d.version ? `\n            <version>${resolve(d.version)}</version>` : ''}${d.scope ? `\n            <scope>${d.scope}</scope>` : ''}
        </dependency>`).join('\n');
const analysisPom = `<?xml version="1.0" encoding="UTF-8"?>
<!-- AUTO-GENERATED standalone analysis pom for ${gid}:${aid} — see mule-dependency-graph.mjs.
     Resolves the module's transitive dependency tree without the Mule build extension.
     Does NOT build the Mule app. -->
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>
    <groupId>${gid}</groupId>
    <artifactId>${aid}</artifactId>
    <version>${resolve(ver)}</version>
    <packaging>jar</packaging>
    <properties>
        <mule.version>${props['mule.version']}</mule.version>
        <maven.compiler.source>17</maven.compiler.source>
        <maven.compiler.target>17</maven.compiler.target>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>
    <repositories>
        <repository><id>central</id><url>https://repo.maven.apache.org/maven2</url></repository>
        <repository>
            <id>mulesoft-public</id>
            <url>https://repository.mulesoft.org/nexus/content/repositories/public/</url>
            <releases><enabled>true</enabled></releases><snapshots><enabled>true</enabled></snapshots>
        </repository>
    </repositories>
    <dependencies>
${depXml}
    </dependencies>
</project>
`;
const pomPath = path.join(outDir, 'analysis-pom.xml');
fs.writeFileSync(pomPath, analysisPom);
console.log(`Module: ${gid}:${aid}:${resolve(ver)}  (${deps.length} declared deps)`);
deps.forEach(d => console.log(`  • ${d.groupId}:${d.artifactId}:${resolve(d.version) || '(managed)'}${d.scope ? ':' + d.scope : ''}`));

/* ---------- run mvn ----------
   Use execSync (shell) so Windows resolves `mvn` -> mvn.cmd; quote paths for spaces.
   - tree (text):  maven-dependency-plugin (always available, the reliable baseline)
   - graph (dot):  depgraph-maven-plugin (richer — marks version conflicts & duplicates),
                   with an automatic fallback to `dependency:tree -DoutputType=dot`. */
const DEPGRAPH = 'com.github.ferstl:depgraph-maven-plugin:4.0.3';
const sh = cmd => execSync(cmd, { stdio: ['ignore', 'inherit', 'inherit'], timeout: 280000 });

const runTextTree = () => {
  const out = path.join(outDir, 'dependency-tree.txt');
  try { sh(`mvn -q -f "${pomPath}" dependency:tree -DoutputType=text -DoutputFile="${out}" -B`); return out; }
  catch { console.error('\n[warn] dependency:tree (text) failed — some legacy artifacts may be unresolvable.'); return null; }
};
const runGraphDot = () => {
  const out = path.join(outDir, 'dependency-graph.dot');
  // primary: depgraph-maven-plugin
  try {
    sh(`mvn -q -f "${pomPath}" ${DEPGRAPH}:graph -DgraphFormat=dot -DshowConflicts=true -DshowDuplicates=true -DoutputDirectory="${outDir}" -DoutputFileName=dependency-graph.dot -B`);
    if (fs.existsSync(out)) { console.log('graph tool: depgraph-maven-plugin (conflicts + duplicates shown)'); return { out, tool: 'depgraph' }; }
  } catch { /* fall through */ }
  // fallback: dependency:tree dot
  console.error('[warn] depgraph-maven-plugin unavailable — falling back to dependency:tree dot.');
  try { sh(`mvn -q -f "${pomPath}" dependency:tree -DoutputType=dot -DoutputFile="${out}" -B`); return { out, tool: 'tree' }; }
  catch { return null; }
};
const treeTxt = runTextTree();
const graph = runGraphDot();
if (treeTxt && fs.existsSync(treeTxt)) { console.log('\n=== dependency tree ===\n' + read(treeTxt)); }

/* ---------- re-render the graph dot left-to-right with the root highlighted ---------- */
const findDot = () => { for (const c of ['dot', 'C:/Program Files/Graphviz/bin/dot.exe', 'C:/Program Files (x86)/Graphviz/bin/dot.exe', '/usr/bin/dot', '/opt/homebrew/bin/dot']) { try { execFileSync(c, ['-V'], { stdio: 'ignore' }); return c; } catch {} } return null; };
const dotBin = findDot();
const rendered = [];
if (graph && fs.existsSync(graph.out) && dotBin) {
  let d = read(graph.out);
  // depgraph node ids are "g:a:type"; dependency:tree uses "g:a:type:version"
  const rootId = graph.tool === 'depgraph' ? `${gid}:${aid}:jar` : `${gid}:${aid}:jar:${resolve(ver)}`;
  d = d.replace(/\{/, `{\n  rankdir=LR; ranksep=1.3; nodesep=0.12;\n  "${rootId}" [fillcolor="#fdd", style=filled, shape=box3d];`);
  const lrDot = path.join(outDir, 'dependency-graph-lr.dot');
  fs.writeFileSync(lrDot, d);
  for (const fmt of ['svg', 'png']) {
    const o = path.join(outDir, `dependency-graph-lr.${fmt}`);
    try { execFileSync(dotBin, [`-T${fmt}`, ...(fmt === 'png' ? ['-Gdpi=110'] : []), lrDot, '-o', o]); rendered.push(o); } catch {}
  }
}

/* ---------- report ---------- */
// positional mode: paths relative to the module (tidy); git mode: absolute (reports live under cwd, not the temp clone)
const show = p => tmpClone ? p : path.relative(modPath, p);
console.log(`\nWrote: ${show(pomPath)}`);
[treeTxt, graph && graph.out, ...rendered].filter(Boolean).forEach(p => console.log(`Wrote: ${show(p)}`));
if (!dotBin) console.log('GraphViz `dot` not found — .dot emitted; install GraphViz to render SVG/PNG.');
if (tmpClone) console.log(keepClone ? `Clone kept at: ${tmpClone}` : 'Temp clone removed.');
