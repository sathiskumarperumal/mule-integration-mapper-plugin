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
 * No third-party deps — Node 18+. Requires `mvn` on PATH; GraphViz `dot` optional (for SVG/PNG).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

const modPath = path.resolve(process.argv[2] || '.');
const modPom = path.join(modPath, 'pom.xml');
if (!fs.existsSync(modPom)) { console.error('No pom.xml at ' + modPath); process.exit(1); }
const outDir = path.resolve(process.argv[3] || path.join(modPath, 'mule-dependency-reports'));
fs.mkdirSync(outDir, { recursive: true });
const read = f => fs.readFileSync(f, 'utf8');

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

/* ---------- run mvn dependency:tree (text + dot) ----------
   Use execSync (shell) so Windows resolves `mvn` -> mvn.cmd; quote paths for spaces. */
const runMvn = type => {
  const out = path.join(outDir, type === 'text' ? 'dependency-tree.txt' : 'dependency-graph.dot');
  const cmd = `mvn -q -f "${pomPath}" dependency:tree -DoutputType=${type} -DoutputFile="${out}" -B`;
  try {
    execSync(cmd, { stdio: ['ignore', 'inherit', 'inherit'], timeout: 280000 });
    return out;
  } catch (e) { console.error(`\n[warn] mvn dependency:tree (${type}) failed — some legacy artifacts may be unresolvable.`); return null; }
};
const treeTxt = runMvn('text');
const dotRaw = runMvn('dot');
if (treeTxt && fs.existsSync(treeTxt)) { console.log('\n=== dependency tree ===\n' + read(treeTxt)); }

/* ---------- re-render the dot left-to-right with the root highlighted ---------- */
const findDot = () => { for (const c of ['dot', 'C:/Program Files/Graphviz/bin/dot.exe', 'C:/Program Files (x86)/Graphviz/bin/dot.exe', '/usr/bin/dot', '/opt/homebrew/bin/dot']) { try { execFileSync(c, ['-V'], { stdio: 'ignore' }); return c; } catch {} } return null; };
const dotBin = findDot();
const rendered = [];
if (dotRaw && fs.existsSync(dotRaw) && dotBin) {
  let d = read(dotRaw);
  const rootCoord = `${gid}:${aid}:jar:${resolve(ver)}`;
  d = d.replace(/\{/, `{\n  rankdir=LR; ranksep=1.4; nodesep=0.12;\n  node [shape=box, fontsize=10, fontname=Helvetica, style=filled, fillcolor="#eef"];\n  edge [arrowsize=0.7];\n  "${rootCoord}" [fillcolor="#fdd", shape=box3d];`);
  const lrDot = path.join(outDir, 'dependency-graph-lr.dot');
  fs.writeFileSync(lrDot, d);
  for (const fmt of ['svg', 'png']) {
    const o = path.join(outDir, `dependency-graph-lr.${fmt}`);
    try { execFileSync(dotBin, [`-T${fmt}`, ...(fmt === 'png' ? ['-Gdpi=110'] : []), lrDot, '-o', o]); rendered.push(o); } catch {}
  }
}

/* ---------- report ---------- */
console.log(`\nWrote: ${path.relative(modPath, pomPath)}`);
[treeTxt, dotRaw, ...rendered].filter(Boolean).forEach(p => console.log(`Wrote: ${path.relative(modPath, p)}`));
if (!dotBin) console.log('GraphViz `dot` not found — .dot emitted; install GraphViz to render SVG/PNG.');
