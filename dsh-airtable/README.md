# @local/dsh-airtable

DeepSeek Harness (DSH) connector bundle for the official [Airtable MCP server](https://support.airtable.com/articles/9897799762-using-the-airtable-mcp-server) (`https://mcp.airtable.com/mcp`).

## Capabilities

Once connected, the agent can read and operate on your Airtable data through the `mcp__airtable__*` tool namespace:

- **Search and analyze data** across bases, tables, and views.
- **Create and update records** (batch creation up to 10 records per request).
- **List workspaces and create bases** (`list_workspaces`, `create_base`).
- **Read Airtable Interfaces** (`list_pages_for_base`, `list_records_for_page`, `get_record_for_page`), including with interface-only permissions on supported page layouts.
- **Create and edit interfaces, interface pages, record detail pages, custom elements, and forms**, and submit forms on your behalf.
- **Work with automations**: inspect automations, create/update draft automations, and delete inactive automations.

The `airtableCapabilities` service and `@local/dsh-airtable/capabilities` export provide sanitized capability discovery. `describe()` is local and side-effect free. `status()` reads the configured MCP entry without probing by default and distinguishes plugin-owned, Host-owned and missing namespaces. `status({probe:true, signal, timeoutMs, maxToolNames})` is the only path that calls the existing MCP probe; it enforces bounded tool names/timeouts and returns structured redacted errors. No token value or Authorization template is exposed.

## Authentication

### 1. OAuth with Dynamic Client Registration (Default)

1. Open **Plugins** → **Airtable MCP** in DeepSeek Harness.
2. Click **Connect Airtable** to launch the browser OAuth flow against `https://mcp.airtable.com/mcp` using Dynamic Client Registration (DCR).
3. Select the workspaces, bases, or interfaces you want to grant access to. You can manage base access later at `https://airtable.com/?integrations=thirdParty`.

### 2. Personal Access Token (Optional)

To authenticate with an Airtable Personal Access Token instead of OAuth, set `tokenCredential` on the `airtable` row in `cordis.patch.yml` to the credential/environment variable name holding your token (for example `AIRTABLE_PAT`):

```yaml
- id: airtable
  name: '@local/dsh-airtable'
  config:
    url: https://mcp.airtable.com/mcp
    toolLoading: on-demand
    tokenCredential: AIRTABLE_PAT
```

For a **read-only** connection, create a token or OAuth scope restricted to:
- `data.records:read`
- `schema.bases:read`
- `user.email:read`
- `data.recordComments:read`
- `workspacesAndBases:read`

The checked-in patch selects PAT authentication via `AIRTABLE_PAT`. Remove
`tokenCredential` to use OAuth; the `scope` option only applies to OAuth and
cannot add permissions to an existing PAT.

## Structured-only tool results

DSH 0.2.3-alpha.2 preserves MCP `structuredContent` but renders only `content`.
Airtable can return successful list results with `content: []` and the data in
`structuredContent`. This plugin adds an Airtable-only `tools/post-execute`
fallback that renders that data as JSON when the projection is empty or is the
DSH no-content placeholder. The canonical result is unchanged. Existing text,
images, errors, and other plugins' content/value replacements or blocks are
left untouched. This also avoids duplicate output when DSH renders the data
itself in a future version.

Run the local regression suite with `npm test` (Node's built-in test runner;
no additional dependencies). Reload the installed plugin or restart DSH after
updating its source, then verify `list_workspaces` through the normal MCP tool.

## Configuration

| Field | Default | Description |
|---|---|---|
| `url` | `"https://mcp.airtable.com/mcp"` | Streamable HTTP endpoint for the Airtable MCP server |
| `toolLoading` | `"on-demand"` | `"on-demand"` (loads tools via `mcp__airtable__load_tools`) or `"eager"` (registers all tools upfront) |
| `tokenCredential` | `undefined` | Optional credential name for `Authorization: Bearer ${credential:<name>}` instead of OAuth |
| `clientId` | `undefined` | Optional pre-registered OAuth client ID; omit to use Airtable Dynamic Client Registration (DCR) |
| `scope` | `undefined` | Optional OAuth scope override |
