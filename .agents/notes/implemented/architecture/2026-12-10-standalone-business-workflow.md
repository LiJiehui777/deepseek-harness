# Agent Note: Stand-alone business workflow platform

Status: implemented

English | [中文](2026-12-10-standalone-business-workflow.zh.md)

## Problem

A workflow content plugin needs the Workbench runtime, its Remote namespace and access to admitted actions. A stock DH Web profile must be able to supply those capabilities through a platform package and open its existing storage configuration.

## Decision

The platform distribution builds Host and browser faces from the Workbench and the workflow runtime packages. It bundles the workflow implementation and codec libraries. It shares the Host's Cordis and tool executor and uses the browser's module table for its UI runtime. The browser owns the workflow Remote when the assembly has left that namespace unmounted.

The runtime uses the profile's Storage Domain. It commits durable node output before advancing the checkpoint reference. The official JSON backend uses an atomic whole-unit write for those records. The enhanced profile routes the same domain to its existing SQLite file.

## Alternatives considered

**Platform-owned SQLite.** A private adapter would duplicate Storage Domain routing and require an adoption path for already configured SQLite data. The runtime needs atomic record commits and change notifications, which the stock backend supplies.

**Treat tool names as proof of bundle origin.** The public registry provides callable definitions. A name-based bundle trust rule would let a replacement claim the same trust. The platform uses exact source registration when supported and requires an origin to satisfy a bundle trust list.

## Consequences

One workflow engine serves both distributions. A stock profile discovers unscoped native tools under the Host tool provider and approves writes before dispatch. Its JSON store rewrites a domain file during a commit. The official integration test loads both plugin layers in a clean Web Host and recovers an approval checkpoint after restart. [Workbench documentation](../../../../packages/business-workflow/workbench/README.md)
