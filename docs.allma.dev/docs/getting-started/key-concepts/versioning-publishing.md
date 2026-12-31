# Key Concept: Versioning & Publishing

In any production system, making changes safely and predictably is critical. Allma enforces a disciplined development and deployment lifecycle through its built-in versioning system.

Every Flow and Prompt Template in Allma has versions. You can never modify the "live" version directly.

### The Lifecycle: Draft -> Published

1.  **Creating a Draft:** When you create a new Flow or edit an existing one, you are creating a new **`Draft`** version. This is your personal development sandbox. You can make any changes you want to a `Draft` without affecting the live, production version.

2.  **Iterating and Testing:** You can test `Draft` versions of your Flows by triggering them with a specific version number. The powerful **Sandbox** feature in the Flow Editor also allows you to test individual steps of your draft in isolation.

3.  **Publishing a Version:** Once you are confident that your `Draft` version is working correctly, you can **Publish** it. This action does two things:
    - It marks the selected version as the single, official **`Published`** version.
    - It archives the previously `Published` version, preserving its history.

### How It Works in Practice

- **Only one version can be `Published` at a time.** This is the version that will be executed by default when a Flow is triggered without specifying a version number.
- You can have multiple `Draft` versions of a Flow, allowing different team members to work on different features simultaneously.
- The Admin Panel provides a clear view of all versions, with the ability to visually **diff** the changes between any two versions.

### Importing New Versions via CDK Deploy / Import

The importer (used by `cdk deploy` and `POST /v1/allma/import`) applies one rule to Flows and Prompt Templates whose id already exists:

- If the version number in the imported JSON already exists, that version is overwritten.
- If it does not exist, that version is created. If the imported item has `isPublished: true`, it is then published and the previously published version is unpublished, exactly as when publishing from the Admin Panel.
- The latest version only moves forward: importing a version lower than the current latest fills that slot and leaves the latest version unchanged.

#### Removing a Flow from the Bundle (CDK Deploy only)

The CDK deploy also removes flows from the live stage. The `POST /v1/allma/import` route and `allma-flows deploy` never do.

When a flow is deleted from the config bundle (`initialAllmaConfigPath`), the next `cdk deploy` **unpublishes** it. The flow's `METADATA` item loses its `publishedVersion`, the published version item gets `isPublished: false`, and the flow can no longer start. Flow and version items are **never deleted**, so the history stays intact and nothing is lost.

- **Ownership marker.** Every flow that a bundle imports gets the bundle's id stored on its `METADATA` item as `configBundleId`. The id is `<stack name>/<construct id>` of the config importer resource and does not change when the bundle content changes. Only flows that carry this bundle's id are unpublished.
- **Claiming.** A flow that is in the bundle is stamped with the bundle's id on every import, whoever owned it before. The last bundle to import a flow owns it.
- **Flows of another owner stay published.** Flows created in the Admin Panel, and flows owned by a different bundle id, are never touched.
- **Unknown owner.** A published flow that has no `configBundleId` (or one that is not a non-empty string) is left published. Its id is written to the importer's CloudWatch log in one warning that says its owner is unknown.
- **Empty or failed import.** Nothing is unpublished when the bundle contains no flows, or when the import reports any error. The prune runs last, after every other import step succeeded. If unpublishing one flow fails, the other flows are still processed, the import is reported as failed, and CloudFormation rolls the deploy back ([stack failure and rollback behavior](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/stack-failure-options.html)).
- **First import after upgrading.** Flows imported before this behavior existed have no marker. The first deploy after the upgrade only stamps the flows that are in the bundle, so it unpublishes nothing. A flow removed from the bundle in that same deploy counts as unknown owner and stays published. Unpublish it in the Admin Panel.
- **Re-adding a flow.** Putting the flow back into the bundle publishes it again through the normal import rules above. The marker was kept while it was unpublished.
- **Flows unlocked for visual editing.** The marker is not cleared when someone unlocks a code-authored flow for the Visual Editor, and the per-version `authoringSource` is not consulted, because it also defaults to `visual` for every plain JSON flow and would switch the prune off for all of them. A flow that is still owned by the bundle is therefore unpublished when the bundle drops it, even if it was edited in the Admin Panel. An admin can publish it again from the Admin Panel.

This `Draft` -> `Published` lifecycle provides critical governance and safety, preventing accidental changes to production workflows and ensuring a complete, auditable history of every change made to your business processes.