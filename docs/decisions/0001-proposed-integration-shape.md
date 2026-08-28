# ADR 0001: Model 1 plus direct sandbox integration with adapter boundaries

Status: Proposed

Date: 2026-08-28

Owners: Team

## Context

Model 1 is mandatory. The team has three people and roughly ten days before submission. The Phase 1 sandbox exposes direct RTSP/WebRTC/HLS endpoints through a catalogue. A complete central VMS or general-purpose multi-vendor federation product would create substantial infrastructure scope before the mandatory ANPR, alerting, journey, and demo paths are proven.

## Proposed decision

Implement:

- Model 1 registry and GIS as the control-plane foundation;
- Model 2-style direct integration for the Sentinel sandbox;
- a canonical connector interface separating source discovery/stream access from analytics;
- metadata-first upstream processing and selective evidence retention; and
- a documented evolution path to Model 3-style federation and regional/edge deployment.

Use a modular monolith for registry, watchlists, alerts, journeys, RBAC, and API, with independently scalable media/ANPR workers.

## Consequences

Positive:

- fastest route to the official test feed;
- clear Model 1 compliance;
- fewer distributed-system failure modes in the demo;
- connector boundary supports vendor neutrality; and
- scale story can move inference toward regional/edge nodes.

Negative:

- Phase 1 will not demonstrate a full federation middleware;
- direct source integration logic must remain disciplined behind adapters; and
- some production VMS functions remain roadmap items.

## Alternatives considered

- Model 3 federation first: stronger enterprise integration story, slower mandatory demo path.
- Model 4 central VMS: comprehensive but too broad and infrastructure-heavy for the current team/window.
- Custom architecture without Model 2 framing: permitted, but harder to communicate and justify succinctly.

## Validation and acceptance questions

- Can the chosen stack consume the official catalogue and feeds?
- Can one connector be replaced by a fixture without changing analytics?
- Does the architecture satisfy every mandatory Model 1 item?
- Can the team demonstrate the full observation-to-journey flow by C5?
- Does the scale model explain 80,000 cameras without claiming all video is centralised?

Accept, revise, or reject this ADR by checkpoint C1.
