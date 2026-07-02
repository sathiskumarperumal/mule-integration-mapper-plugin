# mule-integration-mapper-plugin

For a **MuleSoft (Mule 3.x)** application, identify — straight from the flow XML — and draw:

1. **Internal dependencies on other flows/services** (`flow-ref`, `vm:` to sibling flows)
2. **Target endpoints** it interacts with (Database, HTTP/SOAP, JMS, SMTP, File, brokers)
3. **Trigger points** (HTTP, Webhook, JMS, VM, File, Scheduler)

…and produce the module's **dependency tree + graph** — even though `mvn dependency:tree` normally
fails on these modules because of the legacy `mule-app-maven-plugin` build extension.

## Components
| Type | Name | Purpose |
|---|---|---|
| Command | `/mule-integration-map <module> [out]` | Integration diagram + map |
| Command | `/mule-dependency-graph <module> [out]` | Dependency tree + graph |
| Agent | `mule_integration_mapper_agent` | Runs both, verifies against the XML, reports |
| Skill | `mule-integration-mapper` | Flow-XML detection rules + workflow |
| Skill | `mule-dependency-graph` | Standalone-pom dependency-resolution method |
| Script | `scripts/mule-integration-map.mjs` | Flow-XML analyzer (dependency-free Node) |
| Script | `scripts/mule-dependency-graph.mjs` | Standalone-pom tree/graph generator |

## Quick start
```bash
# integration diagram (no Claude needed):
node scripts/mule-integration-map.mjs   /path/to/mule-module
# dependency tree + graph:
node scripts/mule-dependency-graph.mjs  /path/to/mule-module
# dependency tree + graph from a remote repo (shallow/sparse clone to temp, auto-cleaned):
node scripts/mule-dependency-graph.mjs  --git https://github.com/org/repo --module my-module

# or in Claude Code:
/mule-integration-map  /path/to/mule-module
/mule-dependency-graph /path/to/mule-module
/mule-dependency-graph --git https://github.com/org/repo --module my-module
```
> In CI/CD you don't need `--git` — the pipeline already checked out the repo, so pass the workspace
> path (e.g. `$GITHUB_WORKSPACE/<module>`). `--git` is for ad-hoc scans of a repo not on disk.

## Output
- Integration: `<module>/mule-integration-reports/` — `integration-map.json`,
  `integration-diagram.dot` / `.svg` / `.png`
- Dependency: `<module>/mule-dependency-reports/` — `analysis-pom.xml`, `dependency-tree.txt`,
  `dependency-graph.dot`, `dependency-graph-lr.dot` / `.svg` / `.png`

## Requirements
- Node.js 18+
- GraphViz `dot` (optional for rendering): `winget install Graphviz.Graphviz` · `brew install graphviz`
- Maven 3.6+ and network access to Maven Central + `repository.mulesoft.org` (dependency graph only)

## Diagram legend
🟧 trigger points → 🟥 the Mule app → 🟩 internal flow/service dependencies · 🟦 DB / HTTP / JMS / file endpoints.

## Why the standalone pom (dependency graph)
Mule 3.x modules are `packaging=mule` and inherit a rotted `mule-app-maven-plugin` build **extension**;
Maven loads extensions while reading the model, so `mvn dependency:tree` fails before resolving
anything. The Mule **Community** artifacts are still served by `repository.mulesoft.org`, so the
generator writes a self-contained pom (`packaging=jar`, no parent, mulesoft-public repo, declared
deps) and resolves the real transitive tree. It does **not** build the Mule app.

The **graph** is produced by [`depgraph-maven-plugin`](https://github.com/ferstl/depgraph-maven-plugin)
(richer — cleaner labels and version-conflict/duplicate markers), with an automatic fallback to
`mvn dependency:tree -DoutputType=dot` if that plugin can't be resolved. The **text tree** always uses
the built-in `dependency:tree`.

## Scope & limits
- Static regex heuristics over **Mule 3.x** XML — declared endpoints, not DataWeave/dynamic ones.
- **Mule 4** (`src/main/mule/*.xml`) is future work.
- EE/Salesforce modules need the licensed `mule-ee-releases` repo and may not resolve.

Companion to `service-integration-mapper-plugin` (same approach, Java/Spring). Same GraphViz styling,
so Spring and Mule maps compose.
