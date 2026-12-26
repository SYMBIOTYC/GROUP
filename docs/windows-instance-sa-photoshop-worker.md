# Windows Instance capability and SA 2Spine Photoshop worker

**Protocol family:** `symbiotyc.compute.v1`  
**Status:** architecture recorded; implementation and live worker enrollment are blocked.  
**Date:** 2026-12-26

## 1. Purpose and ownership

Symbiotyc Cloud adds a first-class **Windows Instance** compute resource for persistent Windows virtual machines. The first internal workload is the SA 2Spine PSD/PSB-to-Spine conversion worker. A later customer-facing catalog may let tenants rent isolated Windows Instances.

GROUP is the compute control plane: it owns worker identity/enrollment, eligibility, capability policy, scheduling, leases, capacity, quotas, lifecycle coordination and append-only audit. Symbiotyc Cloud owns the product catalog, tenant billing/metering, provider adapters and VM lifecycle. SA owns PSD/PSB interpretation, Photoshop/JSX exporter semantics, Spine package validation and animation pipeline acceptance.

## 2. SA 2Spine job flow

1. A user uploads PSD/PSB on `https://spineanimator.github.io/`; the SA site obtains an opaque, authorized source reference.
2. SA 2Spine Agent submits a versioned `JobIntent` for `photoshop-to-spine.convert` to the private Cloud API. The browser never calls a Windows VM directly.
3. GROUP admits the task only after tenant/project authorization, idempotency, quota, cost ceiling, worker health, capacity and capability checks. It leases the task to an enrolled worker advertising `photoshop.psd2spine`.
4. A Windows ingestion agent downloads the source URL into a per-job workspace. It validates HTTPS, DNS and redirects against SSRF/private-network access, enforces file-size limits, checks PSD/PSB signature/version and computes SHA-256. The URL is never passed to a shell.
5. The agent opens the verified file in licensed Photoshop (CS6 is the current compatibility target) and invokes the managed JSX exporter.
6. The requested source path `/Users/imac/Data/psd2json.jsx` is a macOS path; it is not automatically available on Windows. A versioned, integrity-checked Windows copy/port must be provisioned and its source hash recorded before execution is claimed.
7. The exporter emits a Spine JSON file, `images/` containing separate transparent layer images, and `layers_manifest.json` with dimensions, bounds, alpha and file-link metadata.
8. The worker validates JSON/image references, image dimensions and alpha, package completeness, duplicate names and hashes. It stores the result in private tenant-scoped artifact storage.
9. The worker returns a validated `TaskResult` with artifact reference, SHA-256, exporter version and execution receipt. SA consumes the package and continues scene generation and animation from the user's natural-language description, then performs native Spine Editor 4.3.26 import/save/reopen acceptance.

## 3. Control-plane resource and lifecycle

A Windows Instance record must include: `instance_id`, tenant/project owner, provider/placement, region, image/version, Windows edition/build, vCPU, RAM, disk, network policy, lifecycle state, worker identity, capabilities, heartbeat, capacity, patch state, access grants, lease/retention, metering, cost ceiling and audit reference.

Lifecycle states: `REQUESTED`, `PROVISIONING`, `BOOTING`, `READY`, `DEGRADED`, `STOPPING`, `STOPPED`, `FAILED`, `DELETING`.

A Windows VM is persistent infrastructure, not a GitHub-hosted Actions runner. Actions are ephemeral and may build/test/release the worker agent; they must never be represented as an always-on server. GROUP must not dispatch to a Windows host until enrollment, identity, capabilities, heartbeat, isolation and cost/quota checks pass. User-rentable instances are tenant-isolated resources and must not share the internal SA conversion worker's job workspace or credentials.

## 4. API contract (proposal)

- SA ingress: `POST /v1/conversions`, `GET /v1/conversions/{jobId}`, `POST /v1/conversions/{jobId}/cancel`.
- Internal orchestration translates conversion requests to the versioned GROUP `JobIntent` contract.
- GROUP worker delivery, heartbeat and TaskResult remain private and require enrolled workload identity, short-lived credentials, current lease fencing and append-only audit.
- Cloud catalog/lifecycle APIs provide provision, start, stop, restart, resize, delete, access grants and usage metering.

The VM exposes no public unauthenticated job endpoint and no public RDP. Use a private authenticated relay/polling path or private network. Tenant identity is derived server-side, never from caller-supplied fields.

## 5. Security and platform policy

- Isolated per-job source/output directories, cleanup and retention expiry.
- URL validation against SSRF, DNS rebinding, redirect abuse and private/link-local destinations.
- Private artifact storage with tenant ACL, immutable SHA-256 manifest and deletion lifecycle.
- Least-privilege Photoshop service account; no routine administrator execution.
- No customer PSD/PSB, licensed Photoshop binaries, credentials or license material in public CI artifacts/releases.
- Remote administration requires approved device identity, ACL, MFA and append-only audit; no public RDP.
- Windows 7/WinPE is a diagnostic/compatibility experiment, not an internet-facing production host. Production requires a supported, patched Windows guest; any legacy Photoshop compatibility image must be isolated and egress-restricted.
- AWS and Oracle are excluded. Do not provision billable compute or enable customer billing without explicit approval and verified provider capacity. No paid instance is being created by this architecture change.

## 6. Acceptance gates

| Gate | Evidence | State |
|---|---|---|
| Persistent VM | Real provider VM ID, supported image, reboot recovery | BLOCKED |
| Worker enrollment | Identity, capability, heartbeat, ACL, audit | BLOCKED |
| Photoshop | Licensed process and GUI verified inside guest | BLOCKED |
| JSX exporter | Exact source/version/hash installed and executed | BLOCKED |
| PSD/PSB ingestion | Positive and SSRF/invalid/oversize negative tests | BLOCKED |
| Output package | JSON + images/ + manifest + hashes/schema validation | BLOCKED |
| SA handoff | JobIntent/TaskResult, idempotency, cancel/retry | BLOCKED |
| Spine acceptance | Import/save/reopen in Spine Editor 4.3.26 | BLOCKED |
| Customer Windows Instance | Tenant lifecycle, isolation, quota and metering | PLANNED |

## 7. Current Windows-PC CI evidence

- [Run #51986331686](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/51986331686/job/160734185900) is completed with conclusion `cancelled`; it is no longer running.
- [Run #51989457865](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/51989457865) failed closed because the guest displayed `CDBOOT: Couldn’t find BOOTMGR`. This was not a successful Windows/WinPE boot.
- Commit `bc38046b45a78c962968722053e526e33685c310` changes the ISO rebuild to explicit BIOS and UEFI El Torito entries and validates the boot catalog. [Run #51995710654](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/51995710654) is the verification run; results must be read before advancing the boot gate.
- No persistent VM, Windows guest, Photoshop process, JSX execution or real PSD conversion has been verified.

## 8. Related records

- [SA-Wiki full workflow and exporter contract](https://github.com/SpineAnimator/SA-wiki/blob/main/docs/111-persistent-windows-photoshop-worker-and-cloud-windows-instances-2026-12-26.md)
- [Symbiotyc Cloud implementation/product record](https://github.com/SYMBIOTYC/SYMBIOTYC-CLOUD/blob/main/docs/windows-instance-and-sa-photoshop-worker.md)

- Run [#51996743106](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/51996743106) successfully captured the unmodified ISO display: the screenshot shows a Windows desktop wallpaper with a loading cursor, while OCR is empty. The patched ISO still fails with `CDBOOT: Couldn’t find BOOTMGR`. This isolates the regression to the ISO rebuild/injection path; it does not prove a usable WinPE shell, startnet execution or Photoshop process. Artifact: [boot proof #51996743106](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/51996743106/artifacts/17930889347).
- Next fix should preserve the original bootable ISO filesystem/boot metadata rather than rebuilding it with genisoimage. The persistent Windows Instance and Photoshop worker remain unprovisioned.

- Run [#51998593560](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/51998593560) verified that the original ISO boots to its WinPE desktop and that the in-place WIM patch preserves bootability. The guest screenshot OCR shows the PE desktop and its utilities. However, the guest did not write the expected `startnet-proof.txt` or `procscan-output.txt` to the attached FAT proof disk; therefore `startnet.cmd` execution and Photoshop process launch are still unverified. Artifact: [boot proof #51998593560](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/51998593560/artifacts/17932437224). Current CI commit: `832b4c6e541b29400ac11ad795082f3c7bf2f82e`.

- Run [#52001693089](https://github.com/SYMBIOTYC/Windows-PC/actions/runs/52001693089) still produced no guest-written proof files. Inspection of the original WIM identified the actual startup chain: `winpeshl.ini` launches `MountPEmedia.exe`, then hidden `start.cmd`, then Shortcuts/PinTool/PEShell; the original `start.cmd` was empty and `startnet.cmd` only ran `wpeinit`. Commit `01c9f220ac72532b8529ae266a1e21ae48dfb8b5` moved the Photoshop launch hook into the real `start.cmd` bootstrap and changed the test to use a visible command shell. Commit `c61ad82547bf7c6c4d94cde91d694ac8e9399201` checks both guest screens for start/Photoshop process evidence. This latest workflow revision has not yet been dispatched because the iMac GitHub CLI executable is no longer available in its current PATH; no claim of Photoshop launch is made.
