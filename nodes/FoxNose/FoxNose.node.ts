import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INode,
	INodeExecutionData,
	INodeListSearchItems,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	jsonParse,
	sleep,
} from 'n8n-workflow';

import { fileFields, fileOperations } from './descriptions/FileDescription';
import { recordFields, recordOperations } from './descriptions/RecordDescription';
import type { CollectionRoute, FilterCondition, RouterRoute, SearchMode } from './helpers';
import {
	MAX_PAGE_SIZE,
	buildFileOutput,
	buildRecordPath,
	buildSearchBody,
	clampLimit,
	collectionsFromRouter,
	conditionsToQuery,
	nextCursor,
	splitList,
} from './helpers';
import { fluxRequest, getConnection } from './transport';
import {
	MAX_FILE_BYTES,
	POLL_INTERVAL_SECONDS,
	buildUploadBody,
	hasState,
	isSettled,
	linkKinds,
	readUploadGrant,
	safeFileName,
	uploadErrorText,
	uploadedFileId,
	waitSeconds,
} from './uploads';

function readQuery(options: IDataObject): IDataObject {
	const qs: IDataObject = {};
	const populate = splitList(options.populate);
	if (populate.length > 0) qs.populate = populate.join(',');
	const locales = splitList(options.returnLocales);
	if (locales.length > 0) qs.return_locales = locales.join(',');
	if (options.fallbackLocales === true) qs.fallback_locales = 'true';
	if (typeof options.searchLocale === 'string' && options.searchLocale.trim() !== '') {
		qs.search_locale = options.searchLocale.trim();
	}
	if (typeof options.truncateText === 'number' && options.truncateText > 0) {
		qs.truncate_text = Math.floor(options.truncateText);
	}
	return qs;
}

function parseJsonObject(node: INode, value: unknown, name: string): IDataObject {
	const parsed =
		typeof value === 'string'
			? jsonParse<unknown>(value, { errorMessage: `${name} is not valid JSON` })
			: value;
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new NodeOperationError(node, `${name} must be a JSON object`);
	}
	return parsed as IDataObject;
}

function optionalNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

async function listCollections(
	context: ILoadOptionsFunctions,
	keep: (collection: CollectionRoute) => boolean,
	filter?: string,
): Promise<INodeListSearchResult> {
	const connection = await getConnection(context);
	const response = await fluxRequest(context, {
		method: 'GET',
		path: `/${encodeURIComponent(connection.apiPrefix)}/_router`,
	});
	const routes = Array.isArray(response.routes) ? (response.routes as RouterRoute[]) : [];
	const needle = (filter ?? '').trim().toLowerCase();
	const results: INodeListSearchItems[] = collectionsFromRouter(routes)
		.filter(keep)
		.filter(
			(collection) =>
				needle === '' ||
				collection.path.toLowerCase().includes(needle) ||
				collection.description.toLowerCase().includes(needle),
		)
		.map((collection) => ({
			name: collection.nested
				? `${collection.path} (replace the {…} parts with parent keys)`
				: collection.path,
			value: collection.path,
			description: collection.description || undefined,
		}));
	return { results };
}

/** While waiting, the last status read starts this long before the deadline. */
const LAST_READ_MS = 1000;
/** How long the file upload may take before it is abandoned. */
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Reads an upload's status. With `wait`, it reads again every 5 seconds while the
 * upload is processing, until it settles or the time is up. Reads while waiting are
 * not retried and are cut off at the deadline, none starts after it, and the last
 * one starts a second before it, so a run waits at most `wait` seconds.
 *
 * `known` is the status known before the first read: an upload just sent is
 * processing. With it, a read that fails returns that status instead of an error,
 * so the upload id is never lost.
 */
async function readUploadStatus(
	context: IExecuteFunctions,
	path: string,
	uploadId: string,
	wait: number,
	itemIndex: number,
	known?: IDataObject,
): Promise<IDataObject> {
	const result = (status: IDataObject) => ({ upload_id: uploadId, ...status });
	const missingState = () =>
		new NodeApiError(
			context.getNode(),
			{ message: 'The upload status has no state' },
			{ message: 'FoxNose returned an upload status without a state', itemIndex },
		);
	if (wait <= 0 && !known) {
		const status = await fluxRequest(context, { method: 'GET', path, itemIndex });
		if (!hasState(status)) throw missingState();
		return result(status);
	}
	const deadline = Date.now() + wait * 1000;
	let last = known;
	for (;;) {
		const remaining = deadline - Date.now();
		if (last && remaining <= 0) return result(last);
		const read = fluxRequest(context, {
			method: 'GET',
			path,
			itemIndex,
			retry: false,
			timeoutMs: Math.max(remaining, 1),
		});
		// with a status already known, a failed read returns it rather than an error
		const status = last ? await read.catch(() => undefined) : await read;
		if (status === undefined) return result(last as IDataObject);
		if (!hasState(status)) {
			if (last) return result(last);
			throw missingState();
		}
		last = status;
		const pause = Math.min(POLL_INTERVAL_SECONDS * 1000, deadline - Date.now() - LAST_READ_MS);
		if (isSettled(status) || pause <= 0) return result(status);
		await sleep(pause);
	}
}

function uploadStatusPath(apiPrefix: string, collection: string, uploadId: string): string {
	return `${buildRecordPath(apiPrefix, collection)}/_uploads/${encodeURIComponent(uploadId)}`;
}

/** Sends one file to the storage origin a grant names, with the grant's token. */
async function sendFile(
	context: IExecuteFunctions,
	grantBody: IDataObject,
	file: { name: string; mimeType: string; data: Buffer },
	itemIndex: number,
): Promise<void> {
	const grant = readUploadGrant(grantBody);
	if (typeof grant === 'string') {
		throw new NodeOperationError(context.getNode(), grant, { itemIndex });
	}
	const boundary = `----foxnose${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
	// Not httpRequestWithAuthentication: the FoxNose credential is never sent to the
	// storage origin, only the one-time token of this grant.
	const response = (await context.helpers.httpRequest({
		method: 'POST',
		url: `${grant.origin}/base/`,
		qs: { jsonerrors: 1 },
		headers: {
			Authorization: `Bearer ${grant.authToken}`,
			'Content-Type': `multipart/form-data; boundary=${boundary}`,
			Accept: 'application/json',
		},
		body: buildUploadBody(grant, file, boundary),
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		disableFollowRedirect: true,
		timeout: UPLOAD_TIMEOUT_MS,
	})) as { statusCode: number; body: unknown };
	if (response.statusCode >= 200 && response.statusCode < 300 && uploadedFileId(response.body)) {
		return;
	}
	const reason = uploadErrorText(response.body);
	throw new NodeApiError(
		context.getNode(),
		{ message: reason ?? `HTTP ${response.statusCode}` },
		{
			message: reason ? `The file upload was refused: ${reason}` : 'The file upload failed',
			description:
				'Nothing was stored. Check the file size and type against what the collection accepts, then run the node again.',
			httpCode: String(response.statusCode),
			itemIndex,
		},
	);
}

export class FoxNose implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'FoxNose',
		name: 'foxNose',
		icon: { light: 'file:foxnose.svg', dark: 'file:foxnose.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{ $parameter["operation"] + ": " + $parameter["resource"] }}',
		description:
			'Search, read and write records in FoxNose, upload files to be checked, and read them with the verdict of their checks',
		defaults: { name: 'FoxNose' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'foxNoseFluxApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Record', value: 'record' },
					{ name: 'File', value: 'file' },
				],
				default: 'record',
			},
			...recordOperations,
			...recordFields,
			...fileOperations,
			...fileFields,
		],
	};

	methods = {
		listSearch: {
			async searchCollections(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				return await listCollections(this, () => true, filter);
			},
			async searchCreatableCollections(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				return await listCollections(
					this,
					(collection) => collection.writeMethods.includes('create'),
					filter,
				);
			},
			async searchUpdatableCollections(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				return await listCollections(
					this,
					(collection) => collection.writeMethods.includes('update'),
					filter,
				);
			},
			async searchFilesCollections(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				return await listCollections(this, (collection) => collection.isFiles, filter);
			},
			async searchUploadableCollections(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				return await listCollections(
					this,
					(collection) => collection.canUpload && collection.writeMethods.includes('create'),
					filter,
				);
			},
			async searchLinkableCollections(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				return await listCollections(
					this,
					(collection) => collection.canLink && collection.writeMethods.includes('create'),
					filter,
				);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const connection = await getConnection(this);

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const collection = this.getNodeParameter('collection', i, '', {
					extractValue: true,
				}) as string;
				const output: IDataObject[] = [];

				if (resource === 'record' && operation === 'search') {
					const options = this.getNodeParameter('searchOptions', i, {}) as IDataObject;
					const conditions = ((this.getNodeParameter('filters', i, {}) as IDataObject).conditions ??
						[]) as FilterCondition[];
					const whereJson =
						typeof options.whereJson === 'string' &&
						options.whereJson.trim() !== '' &&
						options.whereJson.trim() !== '{}'
							? parseJsonObject(this.getNode(), options.whereJson, 'Filter (JSON)')
							: undefined;
					const body = buildSearchBody({
						mode: this.getNodeParameter('searchMode', i) as SearchMode,
						query: this.getNodeParameter('query', i) as string,
						limit: this.getNodeParameter('maxResults', i, 10) as number,
						conditions,
						where: whereJson,
						textFields: splitList(options.textFields),
						vectorFields: splitList(options.vectorFields),
						phrase: options.phrase === true,
						textThreshold: optionalNumber(options.textThreshold),
						topK: optionalNumber(options.topK),
						similarityThreshold: optionalNumber(options.similarityThreshold),
						vectorWeight: optionalNumber(options.vectorWeight),
						textWeight: optionalNumber(options.textWeight),
						boostFactor: optionalNumber(options.boostFactor),
						boostSimilarityThreshold: optionalNumber(options.boostSimilarityThreshold),
						maxBoostResults: optionalNumber(options.maxBoostResults),
						sort: splitList(options.sort),
					});
					const response = await fluxRequest(this, {
						method: 'POST',
						path: buildRecordPath(connection.apiPrefix, collection, { suffix: '_search' }),
						qs: readQuery(options),
						body,
						itemIndex: i,
					});
					output.push(...((response.results ?? []) as IDataObject[]));
				} else if (resource === 'record' && operation === 'get') {
					const options = this.getNodeParameter('getOptions', i, {}) as IDataObject;
					const key = this.getNodeParameter('recordKey', i) as string;
					output.push(
						await fluxRequest(this, {
							method: 'GET',
							path: buildRecordPath(connection.apiPrefix, collection, { key }),
							qs: readQuery(options),
							itemIndex: i,
						}),
					);
				} else if (resource === 'record' && operation === 'getAll') {
					const options = this.getNodeParameter('getAllOptions', i, {}) as IDataObject;
					const returnAll = this.getNodeParameter('returnAll', i, false) as boolean;
					const limit = returnAll ? Infinity : (this.getNodeParameter('limit', i, 50) as number);
					const conditions = ((this.getNodeParameter('filters', i, {}) as IDataObject).conditions ??
						[]) as FilterCondition[];
					const qs: IDataObject = { ...readQuery(options), ...conditionsToQuery(conditions) };
					const sort = splitList(options.sort);
					if (sort.length > 0) qs.sort = sort.join(',');
					const path = buildRecordPath(connection.apiPrefix, collection);
					let cursor: string | undefined;
					const seenCursors = new Set<string>();
					do {
						const remaining = limit - output.length;
						const response = await fluxRequest(this, {
							method: 'GET',
							path,
							qs: {
								...qs,
								limit: clampLimit(Math.min(remaining, MAX_PAGE_SIZE)),
								...(cursor ? { next: cursor } : {}),
							},
							itemIndex: i,
						});
						const results = (response.results ?? []) as IDataObject[];
						output.push(...results.slice(0, Math.max(0, limit - output.length)));
						// Only `next` decides whether another page exists; once the limit is
						// reached, the cursor is not needed.
						cursor = output.length < limit ? nextCursor(response.next) : undefined;
						if (cursor !== undefined) {
							if (seenCursors.has(cursor)) {
								throw new NodeOperationError(
									this.getNode(),
									'FoxNose returned the same page cursor twice. Stopped listing to avoid an endless loop.',
									{ itemIndex: i },
								);
							}
							seenCursors.add(cursor);
						}
					} while (cursor !== undefined && output.length < limit);
				} else if (resource === 'record' && (operation === 'create' || operation === 'update')) {
					const data = parseJsonObject(
						this.getNode(),
						this.getNodeParameter('data', i),
						'Record Data (JSON)',
					);
					if (operation === 'create') {
						const options = this.getNodeParameter('createOptions', i, {}) as IDataObject;
						const body: IDataObject = { data };
						if (typeof options.key === 'string' && options.key.trim() !== '') {
							body.key = options.key.trim();
						}
						output.push(
							await fluxRequest(this, {
								method: 'POST',
								path: buildRecordPath(connection.apiPrefix, collection, { trailingSlash: true }),
								body,
								itemIndex: i,
							}),
						);
					} else {
						const options = this.getNodeParameter('revisionOptions', i, {}) as IDataObject;
						const key = this.getNodeParameter('recordKey', i) as string;
						const headers: IDataObject = {};
						if (
							typeof options.expectedRevision === 'string' &&
							options.expectedRevision.trim() !== ''
						) {
							headers['If-Match'] = options.expectedRevision.trim();
						}
						output.push(
							await fluxRequest(this, {
								method: 'PUT',
								path: buildRecordPath(connection.apiPrefix, collection, {
									key,
									trailingSlash: true,
								}),
								body: { data },
								headers,
								itemIndex: i,
							}),
						);
					}
				} else if (resource === 'file' && operation === 'get') {
					const options = this.getNodeParameter('fileOptions', i, {}) as IDataObject;
					const key = this.getNodeParameter('recordKey', i) as string;
					const record = await fluxRequest(this, {
						method: 'GET',
						path: buildRecordPath(connection.apiPrefix, collection, { key }),
						itemIndex: i,
					});
					const trust = ((record.data ?? {}) as IDataObject).trust as IDataObject | undefined;
					if (!trust || typeof trust !== 'object' || !('verdict' in trust)) {
						throw new NodeOperationError(
							this.getNode(),
							'This record has no file check results. Choose a files collection.',
							{ itemIndex: i },
						);
					}
					output.push(buildFileOutput(record, options.includeRecord === true));
				} else if (resource === 'file' && operation === 'upload') {
					const options = this.getNodeParameter('uploadOptions', i, {}) as IDataObject;
					const field = (this.getNodeParameter('binaryPropertyName', i, 'data') as string).trim();
					const binary = this.helpers.assertBinaryData(i, field);
					const data = await this.helpers.getBinaryDataBuffer(i, field);
					if (data.length > MAX_FILE_BYTES) {
						// before the grant, so a file FoxNose would refuse starts no upload
						throw new NodeOperationError(
							this.getNode(),
							'The file is larger than 50 MiB, the most FoxNose accepts',
							{ itemIndex: i },
						);
					}
					const name =
						typeof options.fileName === 'string' && options.fileName.trim() !== ''
							? options.fileName.trim()
							: (binary.fileName ?? 'file');
					const grantBody = await fluxRequest(this, {
						method: 'POST',
						path: buildRecordPath(connection.apiPrefix, collection, {
							suffix: '_upload-signature',
						}),
						itemIndex: i,
					});
					await sendFile(this, grantBody, { name, mimeType: binary.mimeType, data }, i);
					const uploadId = grantBody.upload_id as string;
					const wait = waitSeconds(options.waitSeconds);
					const status =
						wait > 0
							? await readUploadStatus(
									this,
									uploadStatusPath(connection.apiPrefix, collection, uploadId),
									uploadId,
									wait,
									i,
									{ state: 'processing' },
								)
							: { upload_id: uploadId, state: 'processing' };
					output.push({ ...status, file_name: safeFileName(name) });
				} else if (resource === 'file' && operation === 'getUploadStatus') {
					const options = this.getNodeParameter('statusOptions', i, {}) as IDataObject;
					const uploadId = String(this.getNodeParameter('uploadId', i) ?? '').trim();
					if (uploadId === '') {
						throw new NodeOperationError(this.getNode(), 'The upload ID is empty', {
							itemIndex: i,
						});
					}
					output.push(
						await readUploadStatus(
							this,
							uploadStatusPath(connection.apiPrefix, collection, uploadId),
							uploadId,
							waitSeconds(options.waitSeconds),
							i,
						),
					);
				} else if (resource === 'file' && operation === 'createUploadLink') {
					const options = this.getNodeParameter('linkOptions', i, {}) as IDataObject;
					const body: IDataObject = {};
					if (options.maxFiles !== undefined) {
						const maxFiles = Number(options.maxFiles);
						if (!Number.isInteger(maxFiles) || maxFiles < 1) {
							throw new NodeOperationError(
								this.getNode(),
								'Max Files must be a whole number of at least 1',
								{
									itemIndex: i,
								},
							);
						}
						body.max_files = maxFiles;
					}
					const kinds = linkKinds(options.allowedKinds);
					if (typeof kinds === 'string') {
						throw new NodeOperationError(this.getNode(), kinds, { itemIndex: i });
					}
					if (kinds.length > 0) body.allowed_kinds = kinds;
					output.push(
						await fluxRequest(this, {
							method: 'POST',
							path: buildRecordPath(connection.apiPrefix, collection, {
								suffix: '_upload-link',
							}),
							body,
							itemIndex: i,
						}),
					);
				} else {
					throw new NodeOperationError(
						this.getNode(),
						`The operation "${operation}" is not supported for "${resource}"`,
						{ itemIndex: i },
					);
				}

				returnData.push(...output.map((json) => ({ json, pairedItem: { item: i } })));
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeApiError) {
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject);
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
