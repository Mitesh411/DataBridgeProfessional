# DataBridge Professional Documentation

This index describes the current implementation. The root [README](../README.md) is the user-facing project overview and quick start; [AGENTS.md](../AGENTS.md) contains repository conventions for contributors.

## API and architecture

- [OpenAPI 3.1 contract](openapi.yaml) - machine-readable routes, schemas, and response codes.
- [API reference](api-reference.md) - endpoint inventory and operational notes.
- [System architecture](architecture.md) - current runtime boundaries and deployment model.
- [Application architecture diagram](../.github/modernize/assessment/engines/facts/architecture-diagram.md) - architecture and component relationship diagrams.
- [API architecture](architecture/api.md) - how the shared routes are hosted and maintained.
- [Persistence and database architecture](architecture/database.md) - actual JSON job storage and connected database engine support.
- [Component and data model reference](architecture/classes.md) - current UI components and domain contracts.

## Development and operations

- [Development guide](development-guide.md) - setup, scripts, and test workflow.
- [Operations guide](operations.md) - configuration, deployments, health checks, and operational limits.
- [Repository structure](folder-structure.md) - source, tests, and configuration layout.
- [Security posture notes](stride-analysis-report.md) - implementation facts and known security boundaries; not a penetration-test report.
- [Product roadmap](../ProductRoadmap.md) - completed foundations and remaining product work.
