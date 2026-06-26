---
name: mule-integration-mapper
description: This skill should be used when you need to identify, from a MuleSoft (Mule 3.x) application's flow XML, its (1) internal dependencies on other flows/services, (2) target endpoints it interacts with (databases, HTTP/SOAP services, JMS queues, SMTP, files, brokers), and (3) trigger points (HTTP, Webhook, JMS, VM, File, Scheduler) — and render an integration diagram. Activates when a user asks to map a Mule app's integrations, find what a flow calls or is triggered by, or draw a Mule flow context/integration diagram. Targets Mule 3.x src/main/app/*.xml.
---

# Mule Integration Mapper

## Overview
Given a MuleSoft (Mule 3.x) application, derive a **config-level integration map** from its flow XML
and render it as a GraphViz diagram with the same styling as the Java/Spring mapper (so maps compose).

The work is one dependency-free Node script: `scripts/mule-integration-map.mjs`.

## Prerequisites
| Tool | Check | Install |
|---|---|---|
| Node.js 18+ | `node --version` | https://nodejs.org |
| GraphViz `dot` | `dot -V` | `winget install Graphviz.Graphviz` / `brew install graphviz` / `apt install graphviz` |

GraphViz is optional — without it the script still emits `integration-diagram.dot`.

## Step 1 — Run the analyzer
```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mule-integration-map.mjs" <mule-app-path> [out-dir]
```
`<mule-app-path>` is the module dir (it looks under `src/main/app/*.xml`) or any folder of Mule XMLs.
Default `out-dir` is `<app>/mule-integration-reports/`. It writes `integration-map.json`,
`integration-diagram.dot`, and `integration-diagram.svg` + `.png` (if `dot` is present).

## Step 2 — Detection rules (so findings are explainable)
| Question | Mule 3.x signal |
|---|---|
| Trigger — HTTP / Webhook | `<http:listener>` (Webhook if path matches `webhook`/`hook`/`callback`); port resolved from `<http:listener-config>` |
| Trigger — JMS / VM / File / Email / Ajax | `<jms:inbound-endpoint>`, `<vm:inbound-endpoint>`, `<file:inbound-endpoint>`, `<smtp/pop3/imap:inbound-endpoint>`, `<ajax:inbound-endpoint>` |
| Trigger — Scheduler | `<poll>` |
| Internal dep (sibling flow) | `<flow-ref>`, `<vm:outbound-endpoint>` |
| Endpoint — JMS | `<jms:outbound-endpoint>` (+ broker URL from the referenced `<jms:*-connector brokerURL=…>`) |
| Endpoint — Database | `<db:insert|select|update|delete|execute-ddl|…>` (+ JDBC URL from `<db:*-config>` → Spring datasource bean) |
| Endpoint — HTTP/SOAP | `<http:request>` (host/port from `<http:request-config>`; internal vs external by host) |
| Endpoint — Email / File | `<smtp:outbound-endpoint>`, `<file|ftp|sftp:outbound-endpoint>` |

The `attr()` matcher ignores `doc:name` so the real `name=` is used for config resolution.

## Step 3 — Present the result
Read `integration-map.json` and report:
- A per-question breakdown listing each trigger, internal flow dependency, and target endpoint, with
  the **flow name** and **file** each was found in.
- The diagram path (prefer the SVG).
- For a multi-flow app, note that triggers/deps/endpoints are attributed to their owning flow.

## Notes & limits
- Static regex heuristics over Mule 3.x XML — finds **declared** endpoints, not ones built dynamically
  in DataWeave/expressions. Call that out if the app uses dynamic URLs/queues.
- Mule 4 (`src/main/mule/*.xml`, different namespaces) is not covered in v1.
- For the module's **dependency tree/graph**, use the companion skill `mule-dependency-graph`.
