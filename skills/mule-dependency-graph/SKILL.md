---
name: mule-dependency-graph
description: This skill should be used when you need a dependency tree and dependency graph for a single MuleSoft (Mule 3.x) Maven module, where a normal `mvn dependency:tree` fails because the module inherits the legacy mule-app-maven-plugin build extension. It generates a standalone analysis pom (packaging=jar, no parent, mulesoft-public repo) so Maven can resolve the real transitive tree, then renders a GraphViz graph. Activates when a user asks for a Mule module's dependency tree or graph, or hits an "Unresolveable build extension: mule-app-maven-plugin" error.
---

# Mule Dependency Tree & Graph

## Overview
Mule 3.x example modules use `packaging=mule` and inherit a rotted `mule-app-maven-plugin` build
**extension** from their aggregator parent. Maven loads build extensions while reading the project
model, so `mvn dependency:tree` fails for every module — before resolution even starts. The Mule
**Community** artifacts themselves are still served by `repository.mulesoft.org`, so the fix is to
analyze the module through a **standalone pom that drops the extension**.

The work is one Node script: `scripts/mule-dependency-graph.mjs`.

## Prerequisites
| Tool | Check | Install |
|---|---|---|
| Maven 3.6+ | `mvn -v` | https://maven.apache.org |
| Node.js 18+ | `node --version` | https://nodejs.org |
| Git | `git --version` | only for `--git` mode (remote repo scan) |
| GraphViz `dot` | `dot -V` | `winget install Graphviz.Graphviz` / `brew install graphviz` |
| Network | — | access to Maven Central + `repository.mulesoft.org` |

## Step 1 — Run the generator
```bash
# local module dir (containing pom.xml):
node "${CLAUDE_PLUGIN_ROOT}/scripts/mule-dependency-graph.mjs" <module-path> [out-dir]

# or scan a remote repo directly (shallow/sparse clone to a temp dir, auto-cleaned):
node "${CLAUDE_PLUGIN_ROOT}/scripts/mule-dependency-graph.mjs" --git <url> [--module <subpath>] [--ref <branch>] [--out <dir>] [--keep]
```
`<module-path>` is the module dir containing `pom.xml`. Default `out-dir` is
`<module>/mule-dependency-reports/`. In `--git` mode, reports default to `./mule-dependency-reports/`
(under the current dir, since the clone is temporary); pass `--module` for a multi-module repo so the
clone stays sparse, and `--keep` to retain the clone for inspection.

> In a **CI/CD pipeline** you don't need `--git` — the checkout step already put the repo on disk, so
> just pass the workspace path (`$GITHUB_WORKSPACE/<module>`, `$CI_PROJECT_DIR/<module>`, …). `--git`
> is for ad-hoc scans of a repo you don't have checked out.

## Step 2 — What it does
1. Reads the module `pom.xml`: groupId/artifactId/version + declared `<dependencies>`.
2. Resolves `${...}` versions from the **aggregator root** `<properties>` (walks up to the
   `packaging=pom` parent; defaults `mule.version=3.8.0`).
3. Writes `analysis-pom.xml`: `packaging=jar`, **no `<parent>`**, properties inlined, repositories =
   Maven Central + `https://repository.mulesoft.org/nexus/content/repositories/public/`, declared deps copied.
4. **Tree (text):** `mvn dependency:tree -DoutputType=text` — the reliable baseline (maven-dependency-plugin, always available).
   **Graph (dot):** `com.github.ferstl:depgraph-maven-plugin:graph` — the **primary**, richer graph (cleaner
   labels with scope, and **version-conflict / duplicate** markers). If that plugin can't be resolved, it
   **automatically falls back** to `dependency:tree -DoutputType=dot`. The chosen tool is printed (`graph tool: …`).
5. Re-renders the dot **left-to-right** with the root node highlighted →
   `dependency-graph-lr.svg`/`.png` (the readable one; the raw `dependency-graph.dot` is top-down/wide).

## Step 3 — Present the result
Report the `dependency-tree.txt` (root + direct deps + notable transitive subtrees), the path to
`dependency-graph-lr.svg`, and a one-line reading (which subtree dominates; which deps are
`provided` because the Mule runtime supplies them at deploy time).

## Notes & limits
- This does **not** build the Mule app; it resolves the declared deps via a standalone pom. The
  original `mule` packaging/extension is intentionally bypassed.
- **EE / Salesforce** modules (`*-ee`, `mule-module-sfdc`) resolve from the licensed
  `mule-ee-releases` repo and may fail from public repos — prefer Community modules, and report any
  unresolved coordinates rather than failing silently.
- If `mvn` or `dot` is missing the script degrades gracefully (emits what it can and says so).
