# Native Compression model delegation plan — historical record

**Superseded 15 December 2026**

This appendix no longer assigns implementation waves or files. The [roadmap](../roadmap.md) owns current work IDs, dependencies, exclusive ownership, model assignments, and acceptance criteria. The [development guide](../development.md) owns delegation and verification procedures.

The useful controls retained are: resolve effective Routing, provider, and host `allowedModels` configuration; estimate the actual combined input/output budget; call `select_subagent_model` before every child; preserve the returned endpoint and `descriptionPrefix`; stop on a null route or host rejection; keep source domains disjoint; and verify requested, selected, and actual execution evidence separately.

The former CTX-T/S/Q/P/E mock and simulation packages are withdrawn. They are not prerequisites for future native capabilities and must not be used to claim E01–E18 coverage. N3–N5b require the public contracts in the [future-capability register](future-capabilities.md).

This historical document itself supplied no dispatch or implementation evidence. Actual delegation evidence for the architecture consolidation is recorded in the [implementation register](implementation.md). No model, source, profile, or production routing configuration is changed by consolidating this record.
