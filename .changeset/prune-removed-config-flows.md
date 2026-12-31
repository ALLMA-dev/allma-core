---
'@allma/core-types': minor
'@allma/core-cdk': minor
---

A flow removed from the config bundle (`initialAllmaConfigPath`) is now unpublished on the next `cdk deploy`. It is never deleted, and adding it back publishes it again. Only flows that the same bundle imported before are unpublished: flows made in the Admin Panel or imported by another bundle stay published, and so do flows whose owner is unknown, which are named in the importer log. An empty or failed import unpublishes nothing. The first import after the upgrade only stamps ownership (`configBundleId` on the flow metadata), so it unpublishes nothing. `allma-flows deploy` and `POST /v1/allma/import` do not prune. The Admin Panel lists of flows, prompts and tags now return every page instead of the first 1 MB.
