---
description: Mule Integration Map — scan a MuleSoft (Mule 3.x) module's flow XML to identify its internal flow dependencies, target endpoints, and trigger points (HTTP/Webhook/JMS/VM/File/Scheduler), and render a GraphViz integration diagram.
argument-hint: <path-to-mule-module> [out-dir]
allowed-tools: [Bash, Read, Write, Edit, Glob, Grep, TodoWrite]
---

# Mule Integration Map

Target Mule module: **$ARGUMENTS**

Launch the `mule_integration_mapper_agent` against **$ARGUMENTS** to identify, from the flow XML:
1. internal dependencies on other flows/services,
2. target endpoints it interacts with (DB, HTTP/SOAP, JMS, SMTP, file), and
3. trigger points (HTTP, Webhook, JMS, VM, File, Scheduler),

then render the integration diagram. Report the per-question breakdown (each finding traced to its
flow and file) and the paths to `integration-map.json` and `integration-diagram.svg`.
