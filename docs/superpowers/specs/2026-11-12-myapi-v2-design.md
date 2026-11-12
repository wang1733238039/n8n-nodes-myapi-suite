# MyAPI v2 approved design and execution plan

The user approved the interactive prototype and authorized implementation, deployment to the existing Docker n8n host, and the garment try-on regression.

## Design

One package retains three stable node identifiers and the existing myApi credential. Credentials save Base URL, API Key and authentication only. Model and business fields belong to each instance; upstream values require an explicit expression.

Version 1 behavior stays available through n8n versioned nodes. New nodes default to version 2, with registered protocol adapters, shared media/task processing, and a contract containing contractVersion, kind, success, status, taskId, model, data, meta and error.

Image/video actions are wait, submit and query. Query never submits; sync adapters reject asynchronous actions. Unknown submission outcomes are not automatically resubmitted. Explicit idempotent retries require a supported provider header and stable caller key. Polling preserves task IDs on errors and timeouts. Concurrency is per execution, not global provider throttling.

Advanced protocol mappings are grouped separately from normal business inputs. Authenticated endpoint paths must remain on the credential origin. Asset downloads never receive API credentials. Media accepts URL/Data URL/Base64/Binary and detects file type from signatures.

## Plan and acceptance

1. Snapshot source and live workflow; inspect current service and package.
2. Implement v2 adapters, task/media runtime, native configuration and versioned wrappers.
3. Verify contract, safe retry, query-only behavior, independent parameters, media and v1 compatibility. Build and pack.
4. Back up deployed package/workflow, check running jobs, install only this package, restart only n8n.
5. Migrate QieziFZSSN8N01 in place while preserving webhook, credential and final output identifiers.
6. Test the same model image with white and red garments. Verify terminal executions and independently readable output images.
7. Check the existing EasyAI application if an authorized session is available; report any unverified platform boundary.

Only the test environment is in scope. Do not alter Zhifou, upgrade n8n, replace credentials or delete server data. The server currently has about 1.7 GiB free.
