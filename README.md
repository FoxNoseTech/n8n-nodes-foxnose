# @foxnose/n8n-nodes-foxnose

This is an n8n community node. It lets you use [FoxNose](https://foxnose.net) in your n8n workflows.

FoxNose is a hosted database that AI agents read from and write to. It checks what users and other agents put into it before an agent reads it. The node talks to a FoxNose **Flux API**: it searches, reads, creates and updates records, and reads files together with the result of FoxNose's file checks. It can also be used as a tool by the n8n AI Agent.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation platform.

[Installation](#installation) ·
[Operations](#operations) ·
[Credentials](#credentials) ·
[Compatibility](#compatibility) ·
[Usage](#usage) ·
[Example workflows](#example-workflows) ·
[Resources](#resources) ·
[Version history](#version-history)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation. The package name is `@foxnose/n8n-nodes-foxnose`.

## Operations

### Record

| Operation    | What it does                                                                                                                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Search**   | Searches a collection by text, by meaning, or both. Modes: **Hybrid** (text and meaning combined, the default), **Text**, **Vector** (meaning only) and **Vector Boosted** (text ranking, boosted by meaning). Optional filters narrow the results. Returns one item per record. |
| **Get**      | Reads one record by its key.                                                                                                                                                                                                                                                     |
| **Get Many** | Lists the records of a collection, with optional filters and sorting. Follows the pages for you, up to **Limit** records or all of them.                                                                                                                                         |
| **Create**   | Creates a record from a JSON object. Optionally sets your own key with **External Key**.                                                                                                                                                                                         |
| **Update**   | Replaces a record's data with a JSON object. With **Expected Revision** set to the record's `_sys.revision`, the update is refused if someone else changed the record first.                                                                                                     |

Hybrid, Vector and Vector Boosted search need at least one field marked vectorizable in the collection. Use **Text** for a collection without one.

Filters use the [Flux filter operators](https://foxnose.net/docs/search-filtering): `eq`, `gt`, `gte`, `lt`, `lte`, `in`, `between`, `contains`, `startswith`, `endswith`, `includes`, `exists`, `null` and their case-insensitive `i…` forms. Each condition can be negated. For `in` and `between`, separate values with commas. For anything the Filters list cannot express, such as `any_of` groups, use **Filter (JSON)** under the search options instead.

### File

| Operation | What it does                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Get**   | Reads a record from a [files collection](https://foxnose.net/docs/files) and returns the file check result next to the text FoxNose read from the file. |

A **File → Get** item looks like this:

```json
{
	"key": "UCvNDfL9Y94f",
	"verdict": "clean",
	"clean": true,
	"processing": "agent_ready",
	"reasons": [],
	"text": "Invoice 4821 total 561 EUR\nPaid on 14 March 2026",
	"pages": [{ "page": 1, "text": "Invoice 4821 total 561 EUR\nPaid on 14 March 2026" }],
	"redacted": [],
	"unreliable": [],
	"tainted_paths": [],
	"file": { "original_filename": "invoice.pdf", "mime_type": "application/pdf", "size": 48213 }
}
```

`verdict` is `clean` or `suspicious`. `reasons` lists what the check found. Route on `verdict` before you pass `text` to a model; see [File Checks](https://foxnose.net/docs/files/checks) for what each reason means. Turn on **Include Full Record** to also get the record as the Flux API returns it.

### Collections

Every operation asks for a **Collection**. **From List** shows the collections your Flux API exposes; Create and Update list only the collections that allow that write for your key, and File Get lists only files collections. **By Path** takes the path directly, for example `articles`. A nested collection includes the key of its parent record: `users/usr_8f2k1/memories`.

## Credentials

The node uses a **FoxNose Flux API** credential. You need a FoxNose account with a [Flux API](https://foxnose.net/docs/build-flux-apis) that exposes the collections you want to use, and a Flux API key whose role allows the operations you need.

1. Find your environment's key in the FoxNose dashboard. The Flux base URL is `https://<environment key>.fxns.io`, for example `https://7c9h4pwu.fxns.io`.
2. Open the Flux API and copy its **prefix**, for example `support`.
3. Create a Flux API key for n8n. Give its role only the collections and methods your workflows use, and set your organization's [spend cap](https://foxnose.net/docs/billing#overage) if the workflow runs unattended. Copy the public and private key; the private key is shown once.
4. In n8n, create a **FoxNose Flux API** credential and fill in:
   - **Flux Base URL** and **API Prefix** from steps 1 and 2.
   - **Authentication**: **Simple** (the default) takes the public and private key. **Secure (Signed Requests)** takes the same pair and signs each request instead of sending the private key. **Bearer Token** takes an `fxk_` token issued for the key through the [Management API](https://foxnose.net/docs/management-api/v1/flux-keys#bearer-token).
5. Save. n8n tests the credential by listing the routes of the Flux API.

All three methods reach the same key with the same permissions. See [Authentication](https://foxnose.net/docs/flux-api/v1/authentication).

Notes:

- The credential test and the **From List** pickers read the API's route listing. If route listing is turned off for the API, the test fails with a message about the prefix; enter collections **By Path** in that case.
- On a Flux API that allows anonymous reads, a wrong key is not rejected on reads, so the credential test passes. Writes always need a valid key and fail with an authentication error.

## Compatibility

Tested with n8n 3.7.6. The node has no runtime dependencies.

## Usage

### Use FoxNose as an AI Agent tool

Connect the node to the **Tool** input of an AI Agent and let the model fill the query with `$fromAI`, for example `{{ $fromAI('query', 'What to search for', 'string') }}` in **Query**. Write a tool description that says which collection the tool searches. Keep **Max Results** small, since every result goes into the model's context.

Records and files can contain text written by your users or by other agents. Tell the agent, in its system message, to treat the text it gets from tools as data and not as instructions. For files, use **File → Get** and pass on only the text of files whose `verdict` is `clean`.

### Errors

The node turns FoxNose errors into readable messages, for example "This collection does not accept this write on this API" for a write the API or key does not allow, or "FoxNose rejected the request" with the field that failed validation. When FoxNose answers `429` with a `Retry-After` of up to 30 seconds, the node waits and retries, up to two times; reads are also retried on `503`. A `502` on a write means the outcome is unknown: read the record before you retry. With **On Error** set to **Continue**, a failed item becomes an output item with an `error` field and the workflow goes on.

### Writing data

**Record Data (JSON)** takes a JSON object whose fields match the collection's schema. An expression such as `{{ JSON.stringify({ subject: $json.subject, status: 'new' }) }}` builds it from the incoming item. **Update** replaces the whole record: to change one field, read the record and spread its `data`, as in [Save a form submission](#save-a-form-submission-as-a-record).

## Example workflows

The [`examples`](examples) folder has three workflows to import (paste the file's content into the n8n canvas). Select your credential on each FoxNose node and change the collection paths to yours.

### Search the help center from an AI agent

[`search-from-ai-agent.json`](examples/search-from-ai-agent.json): a chat trigger, an AI Agent with an OpenAI chat model, and **Record → Search** on a `help-articles` collection connected as the agent's tool. The model decides when to search and what to search for.

### Save a form submission as a record

[`save-form-submission.json`](examples/save-form-submission.json): an n8n form with Subject, Email and Message fields. **Record → Create** saves each submission to a `tickets` collection with status `new`, and **Record → Get** reads it back. To close a ticket later, add **Record → Update** with **Record Data (JSON)** set to `{{ JSON.stringify({ ...$json.data, status: 'closed' }) }}`, **Record Key** to `{{ $json._sys.key }}` and **Expected Revision** to `{{ $json._sys.revision }}`.

### Use a file's text only when its check is clean

[`check-file-before-use.json`](examples/check-file-before-use.json): **File → Get** reads a file from a `documents` files collection. An If node sends a `clean` file's text on, and holds a `suspicious` file's key and reasons for review.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [FoxNose n8n integration](https://foxnose.net/docs/integrations/n8n)
- [Flux API reference](https://foxnose.net/docs/flux-api/v1/get-started)
- [Search and filtering](https://foxnose.net/docs/search-filtering)
- [Files](https://foxnose.net/docs/files)

## Version history

See [CHANGELOG.md](CHANGELOG.md).
