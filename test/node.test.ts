import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import type {
	ICredentialDataDecryptedObject,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => {
	const original = await importOriginal<typeof import('n8n-workflow')>();
	return { ...original, sleep: vi.fn(async () => undefined) };
});

import { authenticateFluxRequest } from '../nodes/FoxNose/auth';
import { FoxNose } from '../nodes/FoxNose/FoxNose.node';

interface Reply {
	statusCode: number;
	body?: unknown;
	headers?: IDataObject;
}

interface ContextExtras {
	/** Credentials the node reads; Simple on a test host by default. */
	credentials?: IDataObject;
	/** Run the credential's authenticate on each request, as n8n does, and record the result. */
	applyAuth?: boolean;
	/** Number of input items; parameters may be a function of the item index. */
	inputCount?: number;
}

function context(
	parameters: IDataObject | ((itemIndex: number) => IDataObject),
	replies: Reply[],
	continueOnFail = false,
	extras: ContextExtras = {},
) {
	const requests: IHttpRequestOptions[] = [];
	const credentials = extras.credentials ?? {
		baseUrl: 'https://env1.fxns.io/',
		apiPrefix: '/blog/',
		authentication: 'simple',
		publicKey: 'P',
		privateKey: 'S',
	};
	const paramsFor = (i: number) => (typeof parameters === 'function' ? parameters(i) : parameters);
	const ctx = {
		getInputData: () => Array.from({ length: extras.inputCount ?? 1 }, () => ({ json: {} })),
		getNode: () => ({ name: 'FoxNose', type: 'foxNose', typeVersion: 1, parameters: {} }),
		getCredentials: async () => credentials,
		getNodeParameter: (name: string, i: number, fallback?: unknown) => {
			const values = paramsFor(i);
			if (name === 'collection') return values.collection;
			return name in values ? values[name] : fallback;
		},
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: vi.fn(async (_name: string, options: IHttpRequestOptions) => {
				const sent = extras.applyAuth
					? await authenticateFluxRequest(credentials as ICredentialDataDecryptedObject, {
							...options,
							headers: { ...(options.headers ?? {}) },
						})
					: options;
				requests.push(JSON.parse(JSON.stringify(sent)));
				const reply = replies.shift();
				if (!reply) throw new Error('unexpected request');
				return { statusCode: reply.statusCode, headers: reply.headers ?? {}, body: reply.body };
			}),
		},
	};
	return { ctx: ctx as unknown as IExecuteFunctions, requests };
}

const node = new FoxNose();

beforeEach(() => {
	vi.mocked(sleep).mockClear();
});

describe('Record > Search', () => {
	it('posts the search body to _search and returns one item per record', async () => {
		const { ctx, requests } = context(
			{
				resource: 'record',
				operation: 'search',
				collection: 'articles',
				searchMode: 'hybrid',
				query: 'reset password',
				maxResults: 5,
				filters: { conditions: [{ field: 'status', operator: 'eq', value: 'published' }] },
				searchOptions: {
					vectorWeight: 0.7,
					textWeight: 0.3,
					populate: 'author',
					vectorFields: 'body',
				},
			},
			[
				{
					statusCode: 200,
					body: {
						results: [
							{ _sys: { key: 'a' }, data: {} },
							{ _sys: { key: 'b' }, data: {} },
						],
					},
				},
			],
		);
		const [items] = await node.execute.call(ctx);
		expect(items.map((item) => (item.json._sys as IDataObject).key)).toEqual(['a', 'b']);
		expect(items[0].pairedItem).toEqual({ item: 0 });
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			method: 'POST',
			url: 'https://env1.fxns.io/blog/articles/_search',
			qs: { populate: 'author' },
			body: {
				search_mode: 'hybrid',
				limit: 5,
				where: { $: { all_of: [{ status__eq: 'published' }] } },
				find_text: { query: 'reset password', fields: [] },
				vector_search: { query: 'reset password', fields: ['body'] },
				hybrid_config: { vector_weight: 0.7, text_weight: 0.3 },
			},
		});
	});
});

describe('Record > Get Many', () => {
	it('follows the next cursor until the limit is reached', async () => {
		const page = (keys: string[], next: string | null) => ({
			statusCode: 200,
			body: { results: keys.map((key) => ({ _sys: { key }, data: {} })), next },
		});
		const { ctx, requests } = context(
			{
				resource: 'record',
				operation: 'getAll',
				collection: 'articles',
				returnAll: false,
				limit: 150,
				filters: { conditions: [{ field: 'status', operator: 'eq', value: 'published' }] },
				getAllOptions: { sort: '-_sys.created_at' },
			},
			[
				page(
					Array.from({ length: 100 }, (_, i) => `k${i}`),
					'https://env1.fxns.io/blog/articles?limit=100&next=CUR1',
				),
				page(
					Array.from({ length: 50 }, (_, i) => `m${i}`),
					'https://env1.fxns.io/blog/articles?limit=50&next=CUR2',
				),
			],
		);
		const [items] = await node.execute.call(ctx);
		expect(items).toHaveLength(150);
		expect(requests.map((request) => request.qs)).toEqual([
			{ where__status__eq: 'published', sort: '-_sys.created_at', limit: 100 },
			{ where__status__eq: 'published', sort: '-_sys.created_at', limit: 50, next: 'CUR1' },
		]);
		expect(requests[0].url).toBe('https://env1.fxns.io/blog/articles');
		expect(requests[0].method).toBe('GET');
	});

	it('stops on the last page when returning all', async () => {
		const { ctx, requests } = context(
			{ resource: 'record', operation: 'getAll', collection: 'articles', returnAll: true },
			[{ statusCode: 200, body: { results: [{ _sys: { key: 'only' } }], next: null } }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items).toHaveLength(1);
		expect(requests).toHaveLength(1);
	});
});

describe('Record > Get, Create, Update', () => {
	it('gets one record by key', async () => {
		const { ctx, requests } = context(
			{ resource: 'record', operation: 'get', collection: 'articles', recordKey: 'dw2q' },
			[{ statusCode: 200, body: { _sys: { key: 'dw2q' }, data: { title: 'Hi' } } }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json).toEqual({ _sys: { key: 'dw2q' }, data: { title: 'Hi' } });
		expect(requests[0].url).toBe('https://env1.fxns.io/blog/articles/dw2q');
	});

	it('creates a record with an external key', async () => {
		const { ctx, requests } = context(
			{
				resource: 'record',
				operation: 'create',
				collection: 'users/u1/memories',
				data: '{"content":"Prefers short answers"}',
				createOptions: { key: 'pref-1' },
			},
			[{ statusCode: 201, body: { resource_key: 'r1', published: true } }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json).toEqual({ resource_key: 'r1', published: true });
		expect(requests[0]).toMatchObject({
			method: 'POST',
			url: 'https://env1.fxns.io/blog/users/u1/memories/',
			body: { data: { content: 'Prefers short answers' }, key: 'pref-1' },
		});
	});

	it('updates with If-Match when an expected revision is set', async () => {
		const { ctx, requests } = context(
			{
				resource: 'record',
				operation: 'update',
				collection: 'tickets',
				recordKey: 't1',
				data: { status: 'closed' },
				revisionOptions: { expectedRevision: '8f2b1c9d' },
			},
			[{ statusCode: 200, body: { resource_key: 't1' } }],
		);
		await node.execute.call(ctx);
		expect(requests[0]).toMatchObject({
			method: 'PUT',
			url: 'https://env1.fxns.io/blog/tickets/t1/',
			body: { data: { status: 'closed' } },
			headers: { 'If-Match': '8f2b1c9d' },
		});
	});

	it('refuses record data that is not a JSON object', async () => {
		const { ctx } = context(
			{ resource: 'record', operation: 'create', collection: 'tickets', data: '[1,2]' },
			[],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(/must be a JSON object/);
	});
});

describe('File > Get', () => {
	it('returns the verdict next to the text', async () => {
		const { ctx, requests } = context(
			{ resource: 'file', operation: 'get', collection: 'invoices', recordKey: 'f1' },
			[
				{
					statusCode: 200,
					body: {
						_sys: { key: 'f1' },
						data: {
							content: [{ page: 1, text: 'Hello' }],
							trust: { verdict: 'suspicious', reasons: ['hidden_text'], processing: 'agent_ready' },
						},
					},
				},
			],
		);
		const [items] = await node.execute.call(ctx);
		expect(requests[0].url).toBe('https://env1.fxns.io/blog/invoices/f1');
		expect(items[0].json).toMatchObject({
			key: 'f1',
			verdict: 'suspicious',
			clean: false,
			reasons: ['hidden_text'],
			text: 'Hello',
		});
	});

	it('refuses a record without file check results', async () => {
		const { ctx } = context(
			{ resource: 'file', operation: 'get', collection: 'articles', recordKey: 'a1' },
			[{ statusCode: 200, body: { _sys: { key: 'a1' }, data: { title: 'x' } } }],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(/no file check results/);
	});
});

describe('errors and Retry-After', () => {
	const get = { resource: 'record', operation: 'get', collection: 'articles', recordKey: 'a' };

	it('waits for Retry-After on 429 and retries', async () => {
		const { ctx, requests } = context(get, [
			{
				statusCode: 429,
				headers: { 'retry-after': '3' },
				body: { message: 'Rate limit exceeded' },
			},
			{ statusCode: 200, body: { _sys: { key: 'a' } } },
		]);
		const [items] = await node.execute.call(ctx);
		expect(items).toHaveLength(1);
		expect(requests).toHaveLength(2);
		expect(sleep).toHaveBeenCalledWith(3000);
	});

	it('gives up after two retries and reports when to retry', async () => {
		const limited = {
			statusCode: 429,
			headers: { 'retry-after': '1' },
			body: { message: 'Rate limit exceeded', error_code: 'rate_limited' },
		};
		const { ctx, requests } = context(get, [limited, limited, limited]);
		const error = await node.execute.call(ctx).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NodeApiError);
		expect((error as NodeApiError).message).toBe('FoxNose rate limit reached: Rate limit exceeded');
		expect((error as NodeApiError).description).toBe('Retry after 1 seconds.');
		expect((error as NodeApiError).httpCode).toBe('429');
		expect(requests).toHaveLength(3);
	});

	it('does not sleep through a long Retry-After', async () => {
		const { ctx, requests } = context(get, [
			{
				statusCode: 429,
				headers: { 'retry-after': '120' },
				body: { message: 'Rate limit exceeded' },
			},
		]);
		const error = (await node.execute.call(ctx).catch((e: unknown) => e)) as NodeApiError;
		expect(error.description).toBe('Retry after 120 seconds.');
		expect(sleep).not.toHaveBeenCalled();
		expect(requests).toHaveLength(1);
	});

	it('does not retry a write that failed with 503', async () => {
		const { ctx, requests } = context(
			{ resource: 'record', operation: 'create', collection: 'tickets', data: '{}' },
			[{ statusCode: 503, headers: { 'retry-after': '1' }, body: { message: 'Unavailable' } }],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(/temporarily unavailable/);
		expect(requests).toHaveLength(1);
	});

	it.each([
		[
			401,
			{ message: 'Invalid API key', error_code: 'authentication_required' },
			/rejected the credentials/,
		],
		[
			403,
			{ message: 'Collection not writable', error_code: 'collection_not_writable' },
			/does not accept this write/,
		],
		[404, { message: 'Resource not found', error_code: 'resource_not_found' }, /^Record not found/],
		[422, { message: 'Validation error', error_code: 'validation_error' }, /rejected the request/],
	])('maps HTTP %i to a readable error', async (statusCode, body, message) => {
		const { ctx } = context(get, [{ statusCode, body }]);
		const error = (await node.execute.call(ctx).catch((e: unknown) => e)) as NodeApiError;
		expect(error).toBeInstanceOf(NodeApiError);
		expect(error.message).toMatch(message);
		expect(error.httpCode).toBe(String(statusCode));
	});

	it('outputs the error as an item when continue on fail is set', async () => {
		const { ctx } = context(
			get,
			[
				{
					statusCode: 404,
					body: { message: 'Resource not found', error_code: 'resource_not_found' },
				},
			],
			true,
		);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json.error).toBe('Record not found: Resource not found');
	});
});

describe('Get Many pagination guards', () => {
	it('stops with an error when the same cursor comes back twice', async () => {
		const page = (next: string) => ({
			statusCode: 200,
			body: {
				results: [{ _sys: { key: next } }],
				next: `https://env1.fxns.io/blog/articles?next=${next}`,
			},
		});
		const { ctx, requests } = context(
			{ resource: 'record', operation: 'getAll', collection: 'articles', returnAll: true },
			[page('C1'), page('C2'), page('C1')],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(/same page cursor twice/);
		expect(requests).toHaveLength(3);
	});

	it('refuses a next link without a cursor instead of stopping early', async () => {
		const { ctx } = context(
			{ resource: 'record', operation: 'getAll', collection: 'articles', returnAll: true },
			[
				{
					statusCode: 200,
					body: {
						results: [{ _sys: { key: 'a' } }],
						next: 'https://env1.fxns.io/blog/articles?limit=100',
					},
				},
			],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(/without a page cursor/);
	});
});

describe('Get Many continuation', () => {
	const params = {
		resource: 'record',
		operation: 'getAll',
		collection: 'articles',
		returnAll: true,
	};

	it('follows a next cursor after an empty page', async () => {
		const { ctx, requests } = context(params, [
			{
				statusCode: 200,
				body: { results: [], next: 'https://env1.fxns.io/blog/articles?next=C1' },
			},
			{ statusCode: 200, body: { results: [{ _sys: { key: 'a' } }], next: null } },
		]);
		const [items] = await node.execute.call(ctx);
		expect(items).toHaveLength(1);
		expect(requests[1].qs).toMatchObject({ next: 'C1' });
	});

	it('refuses a malformed next link on an empty page', async () => {
		const { ctx } = context(params, [
			{ statusCode: 200, body: { results: [], next: 'https://env1.fxns.io/blog/articles' } },
		]);
		await expect(node.execute.call(ctx)).rejects.toThrow(/without a page cursor/);
	});

	it('ignores the cursor once the limit is reached', async () => {
		const page = (key: string) => ({
			statusCode: 200,
			body: {
				results: [{ _sys: { key } }, { _sys: { key: `${key}2` } }],
				next: 'https://env1.fxns.io/blog/articles?next=SAME',
			},
		});
		const { ctx, requests } = context({ ...params, returnAll: false, limit: 4 }, [
			page('a'),
			page('b'),
		]);
		const [items] = await node.execute.call(ctx);
		expect(items).toHaveLength(4);
		expect(requests).toHaveLength(2);
	});
});

describe('several input items', () => {
	it('runs once per item and pairs each output with its item', async () => {
		const { ctx, requests } = context(
			(i) => ({ resource: 'record', operation: 'get', collection: 'articles', recordKey: `k${i}` }),
			[
				{ statusCode: 200, body: { _sys: { key: 'k0' } } },
				{ statusCode: 200, body: { _sys: { key: 'k1' } } },
			],
			false,
			{ inputCount: 2 },
		);
		const [items] = await node.execute.call(ctx);
		expect(requests.map((request) => request.url)).toEqual([
			'https://env1.fxns.io/blog/articles/k0',
			'https://env1.fxns.io/blog/articles/k1',
		]);
		expect(items.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
	});
});

describe('Secure authentication through the node', () => {
	const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const credentials = {
		baseUrl: 'https://env1.fxns.io',
		apiPrefix: 'blog',
		authentication: 'secure',
		publicKey: 'PUB',
		privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
	};

	function expectSigned(request: IHttpRequestOptions) {
		const headers = request.headers as Record<string, string>;
		const [scheme, value] = headers.Authorization.split(' ');
		expect(scheme).toBe('Secure');
		const [pub, signature] = value.split(':');
		expect(pub).toBe('PUB');
		expect(typeof request.body).toBe('string');
		const bodyHash = createHash('sha256')
			.update(request.body as string)
			.digest('hex');
		const signed = `${new URL(request.url).pathname}|${bodyHash}|${headers.Date}`;
		expect(verify('sha256', Buffer.from(signed), publicKey, Buffer.from(signature, 'base64'))).toBe(
			true,
		);
	}

	it('signs the exact bytes sent for create and update', async () => {
		const create = context(
			{
				resource: 'record',
				operation: 'create',
				collection: 'tickets',
				data: '{"subject":"Ünïcode ✓","n":1}',
			},
			[{ statusCode: 201, body: { resource_key: 'r1' } }],
			false,
			{ credentials, applyAuth: true },
		);
		await node.execute.call(create.ctx);
		expectSigned(create.requests[0]);
		expect(JSON.parse(create.requests[0].body as string)).toEqual({
			data: { subject: 'Ünïcode ✓', n: 1 },
		});

		const update = context(
			{
				resource: 'record',
				operation: 'update',
				collection: 'tickets',
				recordKey: 'r1',
				data: '{"status":"closed"}',
				revisionOptions: { expectedRevision: 'rev1' },
			},
			[{ statusCode: 200, body: { resource_key: 'r1' } }],
			false,
			{ credentials, applyAuth: true },
		);
		await node.execute.call(update.ctx);
		expectSigned(update.requests[0]);
		expect((update.requests[0].headers as Record<string, string>)['If-Match']).toBe('rev1');
	});

	it('signs every attempt of a retried search', async () => {
		const { ctx, requests } = context(
			{
				resource: 'record',
				operation: 'search',
				collection: 'articles',
				searchMode: 'text',
				query: 'reset',
				maxResults: 3,
			},
			[
				{
					statusCode: 429,
					body: { message: 'Rate limit exceeded' },
					headers: { 'retry-after': '1' },
				},
				{ statusCode: 200, body: { results: [] } },
			],
			false,
			{ credentials, applyAuth: true },
		);
		await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		requests.forEach(expectSigned);
	});
});
