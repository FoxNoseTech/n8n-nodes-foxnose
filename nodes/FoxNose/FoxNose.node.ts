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
import { NodeApiError, NodeConnectionTypes, NodeOperationError, jsonParse } from 'n8n-workflow';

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

export class FoxNose implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'FoxNose',
		name: 'foxNose',
		icon: { light: 'file:foxnose.svg', dark: 'file:foxnose.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{ $parameter["operation"] + ": " + $parameter["resource"] }}',
		description:
			'Search, read and write records in FoxNose, and read uploaded files with the verdict of their checks',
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
