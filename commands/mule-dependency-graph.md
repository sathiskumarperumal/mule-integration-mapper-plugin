---
description: Mule Dependency Graph — generate a dependency tree + graph for a single MuleSoft (Mule 3.x) Maven module via a standalone analysis pom that bypasses the legacy mule-app-maven-plugin build extension.
argument-hint: <path-to-mule-module> [out-dir] | --git <url> [--module <subpath>] [--ref <branch>]
allowed-tools: [Bash, Read, Write, Edit, Glob, Grep, TodoWrite]
---

# Mule Dependency Graph

Target Mule module: **$ARGUMENTS**

Run `scripts/mule-dependency-graph.mjs` against **$ARGUMENTS** to:
1. generate a standalone `analysis-pom.xml` (packaging=jar, no parent, mulesoft-public repo, declared deps),
2. resolve the real transitive dependency tree with `mvn dependency:tree`, and
3. render a left-to-right GraphViz dependency graph.

**$ARGUMENTS** may be either a **local module path**, or a remote repo via
`--git <url> [--module <subpath>] [--ref <branch>] [--out <dir>] [--keep]` — git mode shallow/sparse-clones
into a temp dir, runs the analysis, writes reports under the current dir, and auto-cleans the clone.
(In CI/CD prefer the local path — the pipeline already checked the repo out.)

Report the dependency tree, the path to `dependency-graph-lr.svg`, and any dependency coordinates
that could not be resolved (e.g. EE/Salesforce artifacts needing the licensed mule-ee-releases repo).
