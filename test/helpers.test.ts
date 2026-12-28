import { describe, expect, it } from 'vitest';

import {
	buildFileOutput,
	buildRecordPath,
	buildSearchBody,
	collectionPathSegments,
	collectionsFromRouter,
	conditionsToQuery,
	mapFluxError,
	nextCursor,
	parseRetryAfter,
} from '../nodes/FoxNose/helpers';

const base = { query: 'reset password', limit: 10, conditions: [] };

describe('buildSearchBody', () => {
	it('builds a text search', () => {
		expect(
			buildSearchBody({ ...base, mode: 'text', textFields: ['title'], textThreshold: 0.8 }),
		).toEqual({
			search_mode: 'text',
			limit: 10,
			find_text: { query: 'reset password', fields: ['title'], threshold: 0.8 },
		});
	});

	it('builds a phrase search', () => {
		expect(buildSearchBody({ ...base, mode: 'text', phrase: true })).toEqual({
			search_mode: 'text',
			limit: 10,
			find_phrase: { query: 'reset password', fields: [] },
		});
	});

	it('builds a vector search without text search', () => {
		const body = buildSearchBody({
			...base,
			mode: 'vector',
			vectorFields: ['body'],
			topK: 20,
			similarityThreshold: 0.3,
			textWeight: 0.9,
		});
		expect(body).toEqual({
			search_mode: 'vector',
			limit: 10,
			vector_search: {
				query: 'reset password',
				fields: ['body'],
				top_k: 20,
				similarity_threshold: 0.3,
			},
		});
	});

	it('builds a hybrid search with weights', () => {
		expect(
			buildSearchBody({ ...base, mode: 'hybrid', vectorWeight: 0.7, textWeight: 0.3 }),
		).toEqual({
			search_mode: 'hybrid',
			limit: 10,
			find_text: { query: 'reset password', fields: [] },
			vector_search: { query: 'reset password' },
			hybrid_config: { vector_weight: 0.7, text_weight: 0.3 },
		});
	});

	it('builds a vector-boosted search with boost settings only', () => {
		const body = buildSearchBody({
			...base,
			mode: 'vector_boosted',
			boostFactor: 2,
			boostSimilarityThreshold: 0.5,
			maxBoostResults: 3,
			vectorWeight: 0.5,
		});
		expect(body.vector_boost_config).toEqual({
			boost_factor: 2,
			similarity_threshold: 0.5,
			max_boost_results: 3,
		});
		expect(body.hybrid_config).toBeUndefined();
		expect(body.find_text).toBeDefined();
		expect(body.vector_search).toBeDefined();
	});

	it('turns filters into an all_of where clause', () => {
		const body = buildSearchBody({
			...base,
			mode: 'text',
			conditions: [
				{ field: 'status', operator: 'eq', value: 'published' },
				{ field: 'category', operator: 'in', value: 'tech, science' },
				{ field: 'status', operator: 'in', value: 'archived', negate: true },
				{ field: 'price', operator: 'between', value: '50,200' },
				{ field: 'summary', operator: 'exists', value: 'false' },
			],
			sort: ['-_sys.created_at'],
		});
		expect(body.where).toEqual({
			$: {
				all_of: [
					{ status__eq: 'published' },
					{ category__in: ['tech', 'science'] },
					{ status__not_in: ['archived'] },
					{ price__between: ['50', '200'] },
					{ summary__exists: false },
				],
			},
		});
		expect(body.sort).toEqual(['-_sys.created_at']);
	});

	it('passes a JSON where object through', () => {
		const where = { $: { any_of: [{ a__eq: 1 }, { b__eq: 2 }] } };
		expect(buildSearchBody({ ...base, mode: 'text', where }).where).toBe(where);
	});

	it('refuses filters and a JSON where together', () => {
		expect(() =>
			buildSearchBody({
				...base,
				mode: 'text',
				where: { $: {} },
				conditions: [{ field: 'a', operator: 'eq', value: '1' }],
			}),
		).toThrow(/either Filters or Filter \(JSON\)/);
	});

	it('clamps the limit to 1..100', () => {
		expect(buildSearchBody({ ...base, mode: 'text', limit: 500 }).limit).toBe(100);
		expect(buildSearchBody({ ...base, mode: 'text', limit: 0 }).limit).toBe(1);
	});

	it('refuses an empty query and a too short vector query', () => {
		expect(() => buildSearchBody({ ...base, mode: 'text', query: '  ' })).toThrow(/empty/);
		expect(() => buildSearchBody({ ...base, mode: 'hybrid', query: 'ab' })).toThrow(/3 characters/);
	});

	it('refuses a between filter without two values', () => {
		expect(() =>
			buildSearchBody({
				...base,
				mode: 'text',
				conditions: [{ field: 'price', operator: 'between', value: '5' }],
			}),
		).toThrow(/two values/);
	});
});

describe('conditionsToQuery', () => {
	it('builds where__ parameters, repeating a field and operator as either-or', () => {
		expect(
			conditionsToQuery([
				{ field: 'status', operator: 'eq', value: 'published' },
				{ field: 'status', operator: 'eq', value: 'draft' },
				{ field: 'tags', operator: 'in', value: 'a, b' },
				{ field: 'rating', operator: 'gte', value: '4' },
				{ field: 'deleted', operator: 'null', value: 'yes' },
				{ field: 'title', operator: 'icontains', value: 'api', negate: true },
			]),
		).toEqual({
			where__status__eq: ['published', 'draft'],
			where__tags__in: 'a,b',
			where__rating__gte: '4',
			where__deleted__null: 'true',
			where__title__not_icontains: 'api',
		});
	});

	it('refuses a filter without a field', () => {
		expect(() => conditionsToQuery([{ field: ' ', operator: 'eq', value: 'x' }])).toThrow(
			/no field/,
		);
	});
});

describe('paths', () => {
	it('builds record paths with encoded segments', () => {
		expect(buildRecordPath('blog', 'articles')).toBe('/blog/articles');
		expect(buildRecordPath('blog', '/articles/', { suffix: '_search' })).toBe(
			'/blog/articles/_search',
		);
		expect(buildRecordPath('assistant', 'users/usr 1/memories', { trailingSlash: true })).toBe(
			'/assistant/users/usr%201/memories/',
		);
		expect(buildRecordPath('blog', 'articles', { key: 'a/b', trailingSlash: true })).toBe(
			'/blog/articles/a%2Fb/',
		);
	});

	it('refuses a path that still holds a placeholder', () => {
		expect(() => collectionPathSegments('users/{users_id}/memories')).toThrow(
			/Replace \{users_id\}/,
		);
		expect(() => collectionPathSegments('/')).toThrow(/empty/);
	});
});

describe('pagination and retry headers', () => {
	it('reads the cursor from a next URL', () => {
		expect(nextCursor('https://x.fxns.io/blog/articles?limit=50&next=abc%3D%3D')).toBe('abc==');
		expect(nextCursor(null)).toBeUndefined();
		expect(nextCursor('')).toBeUndefined();
		expect(() => nextCursor('https://x.fxns.io/blog/articles?limit=50')).toThrow(/page cursor/);
		expect(() => nextCursor('not a url')).toThrow(/page cursor/);
		expect(() => nextCursor(42)).toThrow(/page cursor/);
	});

	it('parses Retry-After in seconds and as a date', () => {
		expect(parseRetryAfter('7')).toBe(7);
		expect(parseRetryAfter(['2.2'])).toBe(3);
		const now = Date.parse('2026-12-27T10:00:00Z');
		expect(parseRetryAfter('Sun, 27 Dec 2026 10:00:12 GMT', now)).toBe(12);
		expect(parseRetryAfter(undefined)).toBeUndefined();
		expect(parseRetryAfter('soon')).toBeUndefined();
	});
});

describe('mapFluxError', () => {
	it('maps the statuses the node explains', () => {
		expect(mapFluxError(401, { message: 'Invalid API key' }).message).toBe(
			'FoxNose rejected the credentials: Invalid API key',
		);
		expect(
			mapFluxError(403, { message: 'Access denied to API blog', error_code: 'access_denied' })
				.description,
		).toMatch(/role/);
		expect(
			mapFluxError(403, { message: 'Not writable', error_code: 'collection_not_writable' }).message,
		).toMatch(/does not accept this write/);
		expect(mapFluxError(404, { error_code: 'resource_not_found' }).message).toBe(
			'Record not found',
		);
		expect(mapFluxError(404, { error_code: 'route_not_found' }).message).toBe(
			'Collection path not found in this Flux API',
		);
		const validation = mapFluxError(422, {
			message: 'Content validation failed',
			error_code: 'content_validation_failed',
			detail: { errors: [{ json_path: '$.title', message: 'is required' }] },
		});
		expect(validation.message).toBe('FoxNose rejected the request: Content validation failed');
		expect(validation.description).toBe('$.title: is required');
		// The shape staging returns for an unknown field: one object, not a list.
		const unknownField = mapFluxError(422, {
			message: 'Invalid data was provided',
			error_code: 'data_validation_error',
			detail: {
				json_path: '$',
				message: "Unknown field 'no_such_field'.",
				validator: 'additionalProperties',
			},
		});
		expect(unknownField.description).toBe("$: Unknown field 'no_such_field'.");
		const limited = mapFluxError(429, { message: 'Rate limit exceeded' }, 42);
		expect(limited.message).toBe('FoxNose rate limit reached: Rate limit exceeded');
		expect(limited.description).toBe('Retry after 42 seconds.');
	});
});

describe('collectionsFromRouter', () => {
	it('trusts write_methods over write routes when the listing has it', () => {
		const collections = collectionsFromRouter([
			{ action: 'schema', path_template: '/notes/_schema', write_methods: [] },
			{ action: 'create', path_template: '/notes/' },
			{ action: 'schema', path_template: '/legacy/_schema' },
			{ action: 'create', path_template: '/legacy/' },
			{ action: 'update', path_template: '/legacy/{legacy_id}/' },
		]);
		expect(collections.map((c) => [c.path, c.writeMethods])).toEqual([
			['legacy', ['create', 'update']],
			['notes', []],
		]);
	});

	it('lists collections with their write methods and files flag', () => {
		const collections = collectionsFromRouter([
			{ action: 'get_many', path_template: '/articles' },
			{ action: 'schema', path_template: '/articles/_schema', description: 'Blog posts' },
			{
				action: 'schema',
				path_template: '/tickets/_schema',
				write_methods: ['create', 'update'],
			},
			{ action: 'schema', path_template: '/invoices/_schema', write_methods: ['create'] },
			{ action: 'upload_status', path_template: '/invoices/_uploads/{upload_id}' },
			{ action: 'schema', path_template: '/users/{users_id}/memories/_schema' },
		]);
		const flags = { canUpload: false, canLink: false };
		expect(collections).toEqual([
			{
				path: 'articles',
				description: 'Blog posts',
				writeMethods: [],
				isFiles: false,
				...flags,
				nested: false,
			},
			{
				path: 'invoices',
				description: '',
				writeMethods: ['create'],
				isFiles: true,
				...flags,
				nested: false,
			},
			{
				path: 'tickets',
				description: '',
				writeMethods: ['create', 'update'],
				isFiles: false,
				...flags,
				nested: false,
			},
			{
				path: 'users/{users_id}/memories',
				description: '',
				writeMethods: [],
				isFiles: false,
				...flags,
				nested: true,
			},
		]);
	});

	it('marks the collections that take uploads and upload links', () => {
		const collections = collectionsFromRouter([
			{ action: 'schema', path_template: '/invoices/_schema', write_methods: ['create'] },
			{ action: 'upload_signature', path_template: '/invoices/_upload-signature' },
			{ action: 'upload_status', path_template: '/invoices/_uploads/{upload_id}' },
			{
				action: 'schema',
				path_template: '/listings/{listings_id}/photos/_schema',
				write_methods: ['create'],
			},
			{
				action: 'upload_signature',
				path_template: '/listings/{listings_id}/photos/_upload-signature',
			},
			{ action: 'upload_link', path_template: '/listings/{listings_id}/photos/_upload-link' },
			{ action: 'schema', path_template: '/inbox/_schema', write_methods: ['create'] },
			{ action: 'upload_signature', path_template: '/inbox/_upload-signature' },
		]);
		expect(collections.map((c) => [c.path, c.isFiles, c.canUpload, c.canLink])).toEqual([
			// write-only: uploads, but File > Get cannot read it
			['inbox', false, true, false],
			['invoices', true, true, false],
			['listings/{listings_id}/photos', false, true, true],
		]);
	});
});

describe('buildFileOutput', () => {
	const record = {
		_sys: { key: 'inv-1' },
		data: {
			file: {
				uuid: 'u1',
				processing: 'agent_ready',
				original_filename: 'invoice.pdf',
				mime_type: 'application/pdf',
				kind: 'document',
				page_count: 2,
				size: 1234,
				name: 'March invoice',
			},
			content: [
				{ page: 1, text: '# Invoice 2031' },
				{ page: 2, text: 'Total: 10 EUR' },
			],
			trust: {
				verdict: 'clean',
				reasons: [],
				processing: 'agent_ready',
				redacted: [],
				unreliable: [{ page: 2, reason: 'low_confidence' }],
				tainted_paths: ['file.original_filename', 'content'],
			},
		},
	};

	it('puts the verdict next to the joined text', () => {
		const output = buildFileOutput(record, false);
		expect(output).toMatchObject({
			key: 'inv-1',
			verdict: 'clean',
			clean: true,
			processing: 'agent_ready',
			text: '# Invoice 2031\n\nTotal: 10 EUR',
			pages: [
				{ page: 1, text: '# Invoice 2031' },
				{ page: 2, text: 'Total: 10 EUR' },
			],
			unreliable: [{ page: 2, reason: 'low_confidence' }],
			file: { original_filename: 'invoice.pdf', page_count: 2, name: 'March invoice' },
		});
		expect(output.record).toBeUndefined();
		expect(buildFileOutput(record, true).record).toBe(record);
	});

	it('reports an unreadable verdict as suspicious', () => {
		const output = buildFileOutput(
			{ _sys: { key: 'x' }, data: { trust: { verdict: 'blocked' } } },
			false,
		);
		expect(output.verdict).toBe('suspicious');
		expect(output.clean).toBe(false);
		expect(output.processing).toBe('storage_only');
		expect(output.text).toBe('');
	});
});
