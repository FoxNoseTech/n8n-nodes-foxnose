# Changelog

## 0.2.0

- File **Upload**: uploads a file from binary data to be checked, into a files collection owned by a parent record, and returns its `upload_id`. Optionally waits up to 60 seconds for the check.
- File **Get Upload Status**: reads the status of an upload, with the `record_key` once the file is stored.
- File **Create Upload Link**: creates a link where someone can upload files for a record, with a file limit and allowed file kinds.
- Two example workflows: checking an email attachment before use, and sending an upload link.

## 0.1.1

- Published from GitHub Actions with npm provenance. No changes to the node.

## 0.1.0

First release.

- **FoxNose** node with Record **Search** (hybrid, text, vector and vector-boosted), **Get**, **Get Many**, **Create** and **Update**, and File **Get** with the file check verdict and the file's text.
- **FoxNose Flux API** credential with Simple, Secure (signed requests) and Bearer token authentication.
- The node can be used as an AI Agent tool.
- Readable messages for FoxNose errors; waits and retries on `429` with a short `Retry-After`.
