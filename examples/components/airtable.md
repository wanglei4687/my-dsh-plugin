# Airtable prompt example

Source: `dsh-airtable/index.js:62-70` and `dsh-airtable/index.js:170-198`

Registration: `ctx.systemPrompt.section({ name: 'airtable:guidance', order: ..., interpolate: false, text: () => ... })`

## Connected state guidance

When the Airtable MCP entry is in `connected` state, the section returns:

```text
# Airtable MCP usage guidelines
- **Tool namespace**: Airtable MCP tools use the `mcp__airtable__*` namespace (or load them first with `mcp__airtable__load_tools` when `toolLoading` is `on-demand`).
- **Batch record creation limit**: Creating records in Airtable via MCP is limited to **10 records per request**. Split larger record insertions into batches of at most 10 records.
- **Creating bases**: Before calling `create_base`, call `list_workspaces` to find the target workspace ID. Creating a base requires workspace Owner or Creator permissions (base-level creator access cannot create a new base).
- **Interface-only access**: When the user has interface-only access to a base, use `list_pages_for_base`, `list_records_for_page`, and `get_record_for_page`. If an unsupported interface page layout returns no records, suggest using a record list/grid page or requesting read-only base access.
- **Automations**: MCP can inspect automations, create/update draft automations, and delete inactive automations. Turning an automation on (deploying), turning off an active automation before deletion, or adding/editing Script actions must be done in the Airtable UI.
- **Permissions & rate limits**: Operations respect the user's Airtable role (Owner/Creator/Editor for read & write; Commenter/Read-only for read) and standard Airtable API rate limits. Development bases in managed apps return 403; target installed child/production bases instead.
```

## Pending authorization states

When authorization is incomplete, the section instead returns status-specific instructions, for example:

```text
# Airtable MCP status
The Airtable MCP plugin (`@local/dsh-airtable`) is installed, but the Airtable account is not authorized yet.
When the user asks to read or operate on Airtable data, ask them to open **Plugins** → **Airtable MCP** and click **Connect Airtable** to complete OAuth authorization in their browser (or configure `tokenCredential` with an Airtable Personal Access Token).
```

## Purpose

This dynamic guidance keeps the agent informed about the current Airtable connection state and the operational limits of the MCP tools.
