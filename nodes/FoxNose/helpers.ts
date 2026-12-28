import type { IDataObject } from 'n8n-workflow';

/** Results per page Flux accepts at most. */
export const MAX_PAGE_SIZE = 100;

export type SearchMode = 'text' | 'vector' | 'hybrid' | 'vector_boosted';

export const FILTER_OPERATORS = [
	'eq',
	'ieq',
	'gt',
	'gte',
	'lt',
	'lte',
	'in',
	'iin',
	'between',
	'contains',
	'icontains',
	'startswith',
	'istartswith',
	'endswith',
	'iendswith',
	'includes',
	'iincludes',
	'exists',
	'null',
] as const;

export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export interface FilterCondition {
	field: string;
	operator: FilterOperator;
	value: string;
	negate?: boolean;
}

const LIST_OPERATORS: ReadonlySet<string> = new Set(['in', 'iin', 'between']);
const BOOLEAN_OPERATORS: ReadonlySet<string> = new Set(['exists', 'null']);

/** Splits a comma-separated parameter into trimmed, non-empty parts. */
export function splitList(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.map((part) => String(part).trim()).filter((part) => part !== '');
	}
	if (typeof value !== 'string') return [];
	return value
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part !== '');
}

/**
 * Turns a collection path as a user writes it into URL segments.
 *
 * `articles`, `/blog/articles/` and `users/usr_8f2k1/memories` are accepted. A
 * path copied from route listing still holding a `{placeholder}` is refused,
 * because the parent record key has to be filled in.
 */
export function collectionPathSegments(path: string): string[] {
	const segments = path
		.trim()
		.split('/')
		.map((segment) => segment.trim())
		.filter((segment) => segment !== '');
	if (segments.length === 0) {
		throw new Error('The collection path is empty');
	}
	const placeholder = segments.find((segment) => /[{}]/.test(segment));
	if (placeholder !== undefined) {
		throw new Error(
			`Replace ${placeholder} in the collection path with the key of the parent record`,
		);
	}
	return segments;
}

/** `/<api>/<collection>[/<key>][/<suffix>]`, every segment URL-encoded. */
export function buildRecordPath(
	apiPrefix: string,
	collectionPath: string,
	options: { key?: string; suffix?: string; trailingSlash?: boolean } = {},
): string {
	const segments = [apiPrefix, ...collectionPathSegments(collectionPath)];
	if (options.key !== undefined) {
		const key = options.key.trim();
		if (key === '') throw new Error('The record key is empty');
		segments.push(key);
	}
	const encoded = segments.map((segment) => encodeURIComponent(segment));
	if (options.suffix) encoded.push(options.suffix);
	return `/${encoded.join('/')}${options.trailingSlash ? '/' : ''}`;
}

function conditionKey(condition: FilterCondition): string {
	const field = condition.field.trim();
	if (field === '') throw new Error('A filter has no field name');
	if (!FILTER_OPERATORS.includes(condition.operator)) {
		throw new Error(`Unknown filter operator: ${String(condition.operator)}`);
	}
	return `${field}__${condition.negate ? 'not_' : ''}${condition.operator}`;
}

function parseBoolean(value: string, operator: string): boolean {
	const normalized = value.trim().toLowerCase();
	if (['true', '1', 'yes', ''].includes(normalized)) return true;
	if (['false', '0', 'no'].includes(normalized)) return false;
	throw new Error(`The value of the "${operator}" filter must be true or false`);
}

/** One `where` condition for a search body: `{ "<field>__<op>": value }`. */
export function conditionToBody(condition: FilterCondition): IDataObject {
	const key = conditionKey(condition);
	const value = condition.value ?? '';
	if (BOOLEAN_OPERATORS.has(condition.operator)) {
		return { [key]: parseBoolean(value, condition.operator) };
	}
	if (LIST_OPERATORS.has(condition.operator)) {
		const parts = splitList(value);
		if (condition.operator === 'between' && parts.length !== 2) {
			throw new Error('The "between" filter needs two values separated by a comma');
		}
		return { [key]: parts };
	}
	return { [key]: value };
}

/** The `where` object of a search body: every condition must hold. */
export function buildWhere(conditions: FilterCondition[]): IDataObject | undefined {
	if (conditions.length === 0) return undefined;
	return { $: { all_of: conditions.map(conditionToBody) } };
}

/** `where__<field>__<op>` query parameters for listing records. */
export function conditionsToQuery(conditions: FilterCondition[]): IDataObject {
	const query: IDataObject = {};
	for (const condition of conditions) {
		const key = `where__${conditionKey(condition)}`;
		let value: string;
		if (BOOLEAN_OPERATORS.has(condition.operator)) {
			value = String(parseBoolean(condition.value ?? '', condition.operator));
		} else if (LIST_OPERATORS.has(condition.operator)) {
			const parts = splitList(condition.value);
			if (condition.operator === 'between' && parts.length !== 2) {
				throw new Error('The "between" filter needs two values separated by a comma');
			}
			value = parts.join(',');
		} else {
			value = condition.value ?? '';
		}
		// The same field and operator twice means "either value" to Flux.
		const existing = query[key];
		if (existing === undefined) query[key] = value;
		else if (Array.isArray(existing)) (existing as string[]).push(value);
		else query[key] = [existing as string, value];
	}
	return query;
}

export interface SearchInput {
	mode: SearchMode;
	query: string;
	limit: number;
	conditions: FilterCondition[];
	where?: IDataObject;
	textFields?: string[];
	vectorFields?: string[];
	phrase?: boolean;
	textThreshold?: number;
	topK?: number;
	similarityThreshold?: number;
	vectorWeight?: number;
	textWeight?: number;
	boostFactor?: number;
	boostSimilarityThreshold?: number;
	maxBoostResults?: number;
	sort?: string[];
}

function dropUndefined(object: IDataObject): IDataObject {
	return Object.fromEntries(
		Object.entries(object).filter(([, value]) => value !== undefined),
	) as IDataObject;
}

/** The JSON body of `POST /<api>/<collection>/_search`. */
export function buildSearchBody(input: SearchInput): IDataObject {
	const query = input.query.trim();
	if (query === '') throw new Error('The search query is empty');
	if (input.mode !== 'text' && query.length < 3) {
		throw new Error(
			'A vector, hybrid or vector-boosted search needs a query of at least 3 characters',
		);
	}

	const body: IDataObject = {
		search_mode: input.mode,
		limit: clampLimit(input.limit),
	};

	if (input.where !== undefined && input.conditions.length > 0) {
		throw new Error('Use either Filters or Filter (JSON), not both');
	}
	const where = input.where ?? buildWhere(input.conditions);
	if (where !== undefined) body.where = where;

	if (input.mode !== 'vector') {
		const textFields = input.textFields ?? [];
		if (input.phrase) {
			body.find_phrase = { query, fields: textFields };
		} else {
			body.find_text = dropUndefined({
				query,
				fields: textFields,
				threshold: input.textThreshold,
			});
		}
	}

	if (input.mode !== 'text') {
		body.vector_search = dropUndefined({
			query,
			fields: input.vectorFields && input.vectorFields.length > 0 ? input.vectorFields : undefined,
			top_k: input.topK,
			similarity_threshold: input.similarityThreshold,
		});
	}

	if (input.mode === 'hybrid') {
		const hybrid = dropUndefined({
			vector_weight: input.vectorWeight,
			text_weight: input.textWeight,
		});
		if (Object.keys(hybrid).length > 0) body.hybrid_config = hybrid;
	}

	if (input.mode === 'vector_boosted') {
		const boost = dropUndefined({
			boost_factor: input.boostFactor,
			similarity_threshold: input.boostSimilarityThreshold,
			max_boost_results: input.maxBoostResults,
		});
		if (Object.keys(boost).length > 0) body.vector_boost_config = boost;
	}

	if (input.sort && input.sort.length > 0) body.sort = input.sort;
	return body;
}

export function clampLimit(limit: number): number {
	if (!Number.isFinite(limit) || limit < 1) return 1;
	return Math.min(Math.floor(limit), MAX_PAGE_SIZE);
}

/**
 * The cursor in a `next` URL Flux returns, or `undefined` on the last page
 * (`next` is null or empty). A `next` value without a cursor is an error, so a
 * listing is never cut short without notice.
 */
export function nextCursor(next: unknown): string | undefined {
	if (next === null || next === undefined || next === '') return undefined;
	let cursor: string | null = null;
	if (typeof next === 'string') {
		try {
			cursor = new URL(next).searchParams.get('next');
		} catch {
			cursor = null;
		}
	}
	if (cursor === null || cursor === '') {
		throw new Error('FoxNose returned a next page link without a page cursor');
	}
	return cursor;
}

/** Seconds from a `Retry-After` header (delta-seconds or an HTTP date). */
export function parseRetryAfter(value: unknown, now: number = Date.now()): number | undefined {
	const raw = Array.isArray(value) ? value[0] : value;
	if (raw === undefined || raw === null || raw === '') return undefined;
	const text = String(raw).trim();
	if (/^\d+(\.\d+)?$/.test(text)) return Math.ceil(Number(text));
	const date = Date.parse(text);
	if (Number.isNaN(date)) return undefined;
	return Math.max(0, Math.ceil((date - now) / 1000));
}

export interface FluxErrorBody {
	message?: string;
	error_code?: string;
	detail?: unknown;
}

export interface MappedError {
	message: string;
	description?: string;
}

function detailText(detail: unknown): string | undefined {
	if (detail === null || detail === undefined) return undefined;
	if (Array.isArray(detail)) {
		const lines = detail.slice(0, 10).map((entry) => {
			if (entry && typeof entry === 'object') {
				const item = entry as IDataObject;
				const where = item.json_path ?? item.loc ?? item.field;
				const what = item.message ?? item.msg ?? JSON.stringify(item);
				return where
					? `${Array.isArray(where) ? where.join('.') : String(where)}: ${String(what)}`
					: String(what);
			}
			return String(entry);
		});
		return lines.join('\n');
	}
	if (typeof detail === 'object') {
		const object = detail as IDataObject;
		if (Array.isArray(object.errors)) return detailText(object.errors);
		if (typeof object.message === 'string' || typeof object.msg === 'string') {
			return detailText([object]);
		}
		if (typeof object.hint === 'string') return object.hint;
		return JSON.stringify(detail);
	}
	return String(detail);
}

/** A readable message for a Flux error response. */
export function mapFluxError(
	status: number,
	body: FluxErrorBody | undefined,
	retryAfterSeconds?: number,
): MappedError {
	const apiMessage = body?.message?.trim();
	const code = body?.error_code;
	const detail = detailText(body?.detail);
	const withApi = (text: string) => (apiMessage ? `${text}: ${apiMessage}` : text);

	switch (status) {
		case 401:
			return {
				message: withApi('FoxNose rejected the credentials'),
				description:
					'Check the Flux base URL, the API prefix, the authentication method and the keys in the FoxNose Flux API credential.',
			};
		case 402:
			return {
				message: withApi('The FoxNose plan allowance or spend cap is reached'),
				description: detail ?? 'Raise the spend cap or wait for the billing period to reset.',
			};
		case 403:
			if (code === 'collection_not_writable') {
				return {
					message: withApi('This collection does not accept this write on this API'),
					description:
						detail ??
						"Allow create or update in the collection's connection to the Flux API, or pick a collection that allows it.",
				};
			}
			return {
				message: withApi('The Flux API key has no access to this'),
				description:
					"Check the key's role: it needs this action (read, create or update) on this API and collection.",
			};
		case 404:
			if (code === 'resource_not_found') {
				return { message: withApi('Record not found'), description: detail };
			}
			if (code === 'owner_not_found') {
				return {
					message: withApi('The parent record in the collection path was not found'),
					description:
						'Check the parent record key in the collection path, and that the key can read the parent collection.',
				};
			}
			if (code === 'route_not_found') {
				return {
					message: withApi('Collection path not found in this Flux API'),
					description:
						'Check the collection path and that the collection is connected to the API. Nested collections need the parent record key in the path.',
				};
			}
			return { message: withApi('Not found'), description: detail };
		case 405:
			return {
				message: withApi('This collection does not allow this operation on this API'),
				description: detail,
			};
		case 408:
			return { message: withApi('The query took too long'), description: detail };
		case 409:
			return { message: withApi('Conflict'), description: detail };
		case 412:
			return {
				message: withApi('The record has changed since the expected revision'),
				description: detail ?? 'Read the record again and repeat the update.',
			};
		case 413:
			return {
				message: withApi('The response is too large'),
				description: 'Populate fewer fields, request fewer records or truncate long text.',
			};
		case 422:
			return { message: withApi('FoxNose rejected the request'), description: detail };
		case 429:
			return {
				message: withApi('FoxNose rate limit reached'),
				description:
					retryAfterSeconds !== undefined
						? `Retry after ${retryAfterSeconds} seconds.`
						: 'Wait a moment and retry.',
			};
		case 502:
			return {
				message: withApi('FoxNose could not complete the request'),
				description:
					'For a create or update, the outcome is unknown: read the record before retrying.',
			};
		case 503:
			return {
				message: withApi('FoxNose is temporarily unavailable'),
				description:
					retryAfterSeconds !== undefined ? `Retry after ${retryAfterSeconds} seconds.` : detail,
			};
		default:
			return {
				message: withApi(`FoxNose returned HTTP ${status}`),
				description: detail,
			};
	}
}

export interface RouterRoute {
	method?: string;
	path_template?: string;
	action?: string;
	description?: string;
	write_methods?: string[];
}

export interface CollectionRoute {
	path: string;
	description: string;
	writeMethods: string[];
	isFiles: boolean;
	/** `_upload-signature` is listed: files can be uploaded through the API. */
	canUpload: boolean;
	/** `_upload-link` is listed: upload links can be created (strict-reference only). */
	canLink: boolean;
	nested: boolean;
}

/** The collections a `/_router` listing names, keyed by collection path. */
export function collectionsFromRouter(routes: RouterRoute[]): CollectionRoute[] {
	const byPath = new Map<string, CollectionRoute & { writeMethodsListed: boolean }>();
	const pathOf = (template: string, suffix: RegExp) =>
		template.replace(suffix, '').replace(/^\/+|\/+$/g, '');

	for (const route of routes) {
		const template = route.path_template;
		if (typeof template !== 'string') continue;
		if (route.action === 'schema') {
			const path = pathOf(template, /\/_schema$/);
			const existing = byPath.get(path);
			byPath.set(path, {
				path,
				description: typeof route.description === 'string' ? route.description : '',
				writeMethods: Array.isArray(route.write_methods) ? [...route.write_methods] : [],
				writeMethodsListed: Array.isArray(route.write_methods),
				isFiles: existing?.isFiles ?? false,
				canUpload: existing?.canUpload ?? false,
				canLink: existing?.canLink ?? false,
				nested: path.includes('{'),
			});
		}
	}
	for (const route of routes) {
		const template = route.path_template;
		if (typeof template !== 'string') continue;
		if (route.action === 'upload_status') {
			const path = pathOf(template, /\/_uploads\/\{[^}]*\}$/);
			const existing = byPath.get(path);
			if (existing) existing.isFiles = true;
		}
		if (route.action === 'upload_signature' || route.action === 'upload_link') {
			const path = pathOf(template, /\/_upload-(signature|link)$/);
			const existing = byPath.get(path);
			if (existing) {
				if (route.action === 'upload_signature') existing.canUpload = true;
				else existing.canLink = true;
			}
		}
		if (route.action === 'create' || route.action === 'update') {
			const path = pathOf(template, route.action === 'update' ? /\/\{[^}]*\}\/?$/ : /\/$/);
			const existing = byPath.get(path);
			// `write_methods` on the schema route is filtered to the calling key: when it
			// is there, it is the answer. Write routes only fill in for a listing without it.
			if (
				existing &&
				!existing.writeMethodsListed &&
				!existing.writeMethods.includes(route.action)
			) {
				existing.writeMethods.push(route.action);
			}
		}
	}
	return [...byPath.values()]
		.map(
			(entry): CollectionRoute => ({
				path: entry.path,
				description: entry.description,
				writeMethods: entry.writeMethods,
				isFiles: entry.isFiles,
				canUpload: entry.canUpload,
				canLink: entry.canLink,
				nested: entry.nested,
			}),
		)
		.sort((a, b) => a.path.localeCompare(b.path));
}

export interface FilePage {
	page: number;
	text: string;
}

/**
 * The output of File > Get: the verdict next to the text, so a workflow can stop
 * on anything but `clean` before the text reaches a model.
 */
export function buildFileOutput(record: IDataObject, includeRecord: boolean): IDataObject {
	const sys = (record._sys ?? {}) as IDataObject;
	const data = (record.data ?? {}) as IDataObject;
	const trust = (data.trust ?? {}) as IDataObject;
	const verdict = trust.verdict === 'clean' ? 'clean' : 'suspicious';
	const processing = trust.processing === 'agent_ready' ? 'agent_ready' : 'storage_only';
	const pages: FilePage[] = Array.isArray(data.content)
		? (data.content as IDataObject[])
				.filter((entry) => entry && typeof entry === 'object')
				.map((entry) => ({ page: Number(entry.page), text: String(entry.text ?? '') }))
		: [];
	const fileBlock = Object.values(data).find(
		(value): value is IDataObject =>
			value !== null &&
			typeof value === 'object' &&
			!Array.isArray(value) &&
			'uuid' in value &&
			'processing' in value,
	);

	const output: IDataObject = {
		key: sys.key,
		verdict,
		clean: verdict === 'clean',
		processing,
		reasons: Array.isArray(trust.reasons) ? trust.reasons : [],
		text: pages.map((page) => page.text).join('\n\n'),
		pages: pages as unknown as IDataObject[],
		redacted: Array.isArray(trust.redacted) ? trust.redacted : [],
		unreliable: Array.isArray(trust.unreliable) ? trust.unreliable : [],
		tainted_paths: Array.isArray(trust.tainted_paths) ? trust.tainted_paths : [],
		file: fileBlock
			? {
					name: fileBlock.name,
					original_filename: fileBlock.original_filename,
					mime_type: fileBlock.mime_type,
					size: fileBlock.size,
					kind: fileBlock.kind,
					page_count: fileBlock.page_count,
				}
			: {},
	};
	if (includeRecord) output.record = record;
	return output;
}
