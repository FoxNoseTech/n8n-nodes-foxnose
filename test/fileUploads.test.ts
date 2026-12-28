import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => {
	const original = await importOriginal<typeof import('n8n-workflow')>();
	return { ...original, sleep: vi.fn(async () => undefined) };
});

import { FoxNose } from '../nodes/FoxNose/FoxNose.node';

interface Reply {
	statusCode: number;
	body?: unknown;
	headers?: IDataObject;
}

const GRANT = {
	publicKey: 'pub',
	uploadBaseUrl: 'https://upload.foxnose.net',
	authToken: 'grant-token',
	tokenExpire: 1900000000,
	store: 'auto',
	metadata: { nonce: 'n1', project: 'p1', env: 'e1' },
	upload_id: 'up_eu1_abc',
	status_token: 'end-user-status-token',
	rotation: 1,
};

const FILE = Buffer.from('%PDF-1.4 test');

function context(
	parameters: IDataObject,
	flux: Reply[],
	storage: Reply[] = [],
	continueOnFail = false,
) {
	const fluxRequests: IHttpRequestOptions[] = [];
	const storageRequests: IHttpRequestOptions[] = [];
	const ctx = {
		getInputData: () => [{ json: {}, binary: { data: { fileName: 'invoice.pdf' } } }],
		getNode: () => ({ name: 'FoxNose', type: 'foxNose', typeVersion: 1, parameters: {} }),
		getCredentials: async () => ({
			baseUrl: 'https://env1.fxns.io/',
			apiPrefix: '/shop/',
			authentication: 'simple',
			publicKey: 'P',
			privateKey: 'S',
		}),
		getNodeParameter: (name: string, _i: number, fallback?: unknown) =>
			name in parameters ? parameters[name] : fallback,
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: vi.fn(async (_name: string, options: IHttpRequestOptions) => {
				fluxRequests.push(JSON.parse(JSON.stringify(options)));
				const reply = flux.shift();
				if (!reply) throw new Error('unexpected Flux request');
				return { statusCode: reply.statusCode, headers: reply.headers ?? {}, body: reply.body };
			}),
			httpRequest: vi.fn(async (options: IHttpRequestOptions) => {
				storageRequests.push(options);
				const reply = storage.shift();
				if (!reply) throw new Error('unexpected storage request');
				return { statusCode: reply.statusCode, headers: reply.headers ?? {}, body: reply.body };
			}),
			assertBinaryData: vi.fn((_i: number, field: string) => {
				if (field !== 'data') {
					throw new NodeOperationError(
						{ name: 'FoxNose' } as never,
						`No binary data property "${field}"`,
					);
				}
				return { fileName: 'invoice.pdf', mimeType: 'application/pdf', data: '' };
			}),
			getBinaryDataBuffer: vi.fn(async () => FILE),
		},
	};
	return { ctx: ctx as unknown as IExecuteFunctions, fluxRequests, storageRequests };
}

const node = new FoxNose();

beforeEach(() => {
	vi.mocked(sleep).mockClear();
});

describe('File > Upload', () => {
	const params = {
		resource: 'file',
		operation: 'upload',
		collection: 'listings/l1/photos',
		binaryPropertyName: 'data',
	};

	it('gets a grant, sends the file to the grant origin only, and returns the upload id', async () => {
		const { ctx, fluxRequests, storageRequests } = context(
			params,
			[{ statusCode: 200, body: GRANT }],
			[{ statusCode: 200, body: '{"file":"f-1"}' }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items).toHaveLength(1);
		expect(items[0].json).toEqual({
			upload_id: 'up_eu1_abc',
			state: 'processing',
			file_name: 'invoice.pdf',
		});
		// no end-user secret or grant token in the output
		expect(JSON.stringify(items[0].json)).not.toContain('token');

		expect(fluxRequests).toHaveLength(1);
		expect(fluxRequests[0]).toMatchObject({
			method: 'POST',
			url: 'https://env1.fxns.io/shop/listings/l1/photos/_upload-signature',
		});
		expect(fluxRequests[0].body).toBeUndefined();

		expect(storageRequests).toHaveLength(1);
		const sent = storageRequests[0];
		expect(sent.method).toBe('POST');
		expect(sent.url).toBe('https://upload.foxnose.net/base/');
		expect(sent.disableFollowRedirect).toBe(true);
		expect(sent.timeout).toBe(300000);
		expect(sent.qs).toEqual({ jsonerrors: 1 });
		const headers = sent.headers as IDataObject;
		expect(headers.Authorization).toBe('Bearer grant-token');
		expect(String(headers['Content-Type'])).toMatch(/^multipart\/form-data; boundary=/);
		const body = (sent.body as Buffer).toString('utf8');
		expect(body).toContain('filename="invoice.pdf"');
		expect(body).toContain('Content-Type: application/pdf');
		expect(body).toContain('%PDF-1.4 test');
		expect(body).toContain('name="metadata[nonce]"\r\n\r\nn1');
		// the FoxNose credential never reaches the storage origin
		expect(Object.keys(headers).sort()).toEqual(['Accept', 'Authorization', 'Content-Type']);
		expect(vi.mocked(ctx.helpers.httpRequestWithAuthentication)).toHaveBeenCalledTimes(1);
	});

	it('uses the file name option', async () => {
		const { ctx, storageRequests } = context(
			{ ...params, uploadOptions: { fileName: 'march.pdf' } },
			[{ statusCode: 200, body: GRANT }],
			[{ statusCode: 200, body: { file: 'f-1' } }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json.file_name).toBe('march.pdf');
		expect((storageRequests[0].body as Buffer).toString('utf8')).toContain('filename="march.pdf"');
	});

	it('waits for the check up to the cap and returns the record key', async () => {
		const { ctx, fluxRequests } = context(
			{ ...params, uploadOptions: { waitSeconds: 30 } },
			[
				{ statusCode: 200, body: GRANT },
				{ statusCode: 200, body: { state: 'processing' } },
				{ statusCode: 200, body: { state: 'ready', record_key: 'rec-1' } },
			],
			[{ statusCode: 200, body: { file: 'f-1' } }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json).toEqual({
			upload_id: 'up_eu1_abc',
			state: 'ready',
			record_key: 'rec-1',
			file_name: 'invoice.pdf',
		});
		expect(fluxRequests.map((r) => r.url)).toEqual([
			'https://env1.fxns.io/shop/listings/l1/photos/_upload-signature',
			'https://env1.fxns.io/shop/listings/l1/photos/_uploads/up_eu1_abc',
			'https://env1.fxns.io/shop/listings/l1/photos/_uploads/up_eu1_abc',
		]);
		expect(vi.mocked(sleep)).toHaveBeenCalledTimes(1);
		expect(vi.mocked(sleep).mock.calls[0][0]).toBeLessThanOrEqual(5000);
	});

	it.each([
		// wait, start of each read in seconds, its timeout in milliseconds
		[12, [0, 5, 10, 11], [12000, 7000, 2000, 1000]],
		[10, [0, 5, 9], [10000, 5000, 1000]],
		[5, [0, 4], [5000, 1000]],
		[1, [0], [1000]],
	])(
		'stops waiting at the deadline of %i seconds and returns processing',
		async (waitSeconds, starts, timeouts) => {
			const now = vi.spyOn(Date, 'now');
			const begin = 1_000_000;
			let clock = begin;
			now.mockImplementation(() => clock);
			vi.mocked(sleep).mockImplementation(async (ms: number) => {
				clock += ms;
			});
			const processing = { statusCode: 200, body: { state: 'processing' } };
			const { ctx, fluxRequests } = context(
				{ ...params, uploadOptions: { waitSeconds } },
				[{ statusCode: 200, body: GRANT }, ...Array(10).fill(processing)],
				[{ statusCode: 200, body: { file: 'f-1' } }],
			);
			const readStarts: number[] = [];
			const helper = vi.mocked(ctx.helpers.httpRequestWithAuthentication);
			const original = helper.getMockImplementation()!;
			helper.mockImplementation(async (...args) => {
				readStarts.push((clock - begin) / 1000);
				return original(...args);
			});
			const [items] = await node.execute.call(ctx);
			now.mockRestore();
			vi.mocked(sleep).mockImplementation(async () => undefined);
			expect(items[0].json.state).toBe('processing');
			// the grant at 0 s, then the status reads; none at or after the deadline
			expect(readStarts.slice(1)).toEqual(starts);
			expect(fluxRequests.slice(1).map((r) => r.timeout)).toEqual(timeouts);
			expect(clock - begin).toBeLessThanOrEqual(waitSeconds * 1000);
		},
	);

	it('returns the upload id when a status read fails while waiting', async () => {
		const { ctx } = context(
			{ ...params, uploadOptions: { waitSeconds: 30 } },
			[
				{ statusCode: 200, body: GRANT },
				{ statusCode: 429, body: { error_code: 'rate_limited' }, headers: { 'retry-after': '5' } },
			],
			[{ statusCode: 200, body: { file: 'f-1' } }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json).toEqual({
			upload_id: 'up_eu1_abc',
			state: 'processing',
			file_name: 'invoice.pdf',
		});
		// no wait for Retry-After while polling
		expect(vi.mocked(sleep)).not.toHaveBeenCalled();
	});

	it('refuses a file over 50 MiB before asking for a grant', async () => {
		const { ctx, fluxRequests, storageRequests } = context(params, []);
		vi.mocked(ctx.helpers.getBinaryDataBuffer).mockResolvedValueOnce(
			Buffer.alloc(50 * 1024 * 1024 + 1),
		);
		await expect(node.execute.call(ctx)).rejects.toThrow('The file is larger than 50 MiB');
		expect(fluxRequests).toHaveLength(0);
		expect(storageRequests).toHaveLength(0);
	});

	it('refuses a grant that names a host outside FoxNose', async () => {
		const { ctx, storageRequests } = context(params, [
			{ statusCode: 200, body: { ...GRANT, uploadBaseUrl: 'https://upload.example.net' } },
		]);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'FoxNose returned an upload address this node cannot use',
		);
		expect(storageRequests).toHaveLength(0);
	});

	it('reports a refused upload without retrying it', async () => {
		const { ctx } = context(
			params,
			[{ statusCode: 200, body: GRANT }],
			[
				{
					statusCode: 400,
					body: '{"error":{"content":"File is too large.","status_code":400}}',
				},
			],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'The file upload was refused: File is too large.',
		);
	});

	it('refuses a grant with an upload origin that is not HTTPS', async () => {
		const { ctx, storageRequests } = context(params, [
			{ statusCode: 200, body: { ...GRANT, uploadBaseUrl: 'http://upload.foxnose.net' } },
		]);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'FoxNose returned an upload address this node cannot use',
		);
		expect(storageRequests).toHaveLength(0);
	});

	it('maps a Flux refusal of the grant', async () => {
		const { ctx, storageRequests } = context(params, [
			{
				statusCode: 404,
				body: { error_code: 'owner_not_found', message: 'Owner not found', detail: null },
			},
		]);
		const error = await node.execute.call(ctx).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NodeApiError);
		expect((error as Error).message).toContain(
			'The parent record in the collection path was not found',
		);
		expect(storageRequests).toHaveLength(0);
	});

	it('fails without binary data, or continues with the error', async () => {
		const missing = { ...params, binaryPropertyName: 'attachment' };
		await expect(node.execute.call(context(missing, []).ctx)).rejects.toThrow(
			'No binary data property "attachment"',
		);
		const [items] = await node.execute.call(context(missing, [], [], true).ctx);
		expect(items[0].json.error).toContain('attachment');
	});
});

describe('File > Get Upload Status', () => {
	const params = {
		resource: 'file',
		operation: 'getUploadStatus',
		collection: 'listings/l1/photos',
		uploadId: ' up_eu1_abc ',
	};

	it('reads the status once by default', async () => {
		const { ctx, fluxRequests } = context(params, [
			{ statusCode: 200, body: { state: 'processing' } },
		]);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json).toEqual({ upload_id: 'up_eu1_abc', state: 'processing' });
		expect(fluxRequests[0]).toMatchObject({
			method: 'GET',
			url: 'https://env1.fxns.io/shop/listings/l1/photos/_uploads/up_eu1_abc',
		});
		expect(vi.mocked(sleep)).not.toHaveBeenCalled();
	});

	it('returns a rejected upload with its reason', async () => {
		const { ctx } = context({ ...params, statusOptions: { waitSeconds: 20 } }, [
			{ statusCode: 200, body: { state: 'rejected', public_reason: 'unsupported_type' } },
		]);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json).toEqual({
			upload_id: 'up_eu1_abc',
			state: 'rejected',
			public_reason: 'unsupported_type',
		});
	});

	it('refuses a status without a state', async () => {
		const { ctx } = context(params, [{ statusCode: 200, body: {} }]);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'FoxNose returned an upload status without a state',
		);
	});

	it('reports a failed first read while waiting', async () => {
		const { ctx } = context({ ...params, statusOptions: { waitSeconds: 20 } }, [
			{ statusCode: 404, body: { error_code: 'not_found', message: 'Not found' } },
		]);
		await expect(node.execute.call(ctx)).rejects.toThrow();
	});

	it('encodes the upload id and refuses an empty one', async () => {
		const { ctx, fluxRequests } = context({ ...params, uploadId: 'a/b' }, [
			{ statusCode: 200, body: { state: 'processing' } },
		]);
		await node.execute.call(ctx);
		expect(fluxRequests[0].url).toBe('https://env1.fxns.io/shop/listings/l1/photos/_uploads/a%2Fb');
		await expect(node.execute.call(context({ ...params, uploadId: '  ' }, []).ctx)).rejects.toThrow(
			'The upload ID is empty',
		);
	});
});

describe('File > Create Upload Link', () => {
	const params = {
		resource: 'file',
		operation: 'createUploadLink',
		collection: 'listings/l1/photos',
	};
	const LINK = {
		upload_url: 'https://e1.upload.fxns.io/u#eu1.token',
		upload_id: 'up_eu1_abc',
		expires_at: '2026-12-31T10:00:00+00:00',
		max_files: 3,
		allowed_kinds: ['image'],
	};

	it('posts the options to _upload-link and returns the link', async () => {
		const { ctx, fluxRequests } = context(
			{ ...params, linkOptions: { maxFiles: 3, allowedKinds: ['image', 'image'] } },
			[{ statusCode: 201, body: LINK }],
		);
		const [items] = await node.execute.call(ctx);
		expect(items[0].json).toEqual(LINK);
		expect(fluxRequests[0]).toMatchObject({
			method: 'POST',
			url: 'https://env1.fxns.io/shop/listings/l1/photos/_upload-link',
			body: { max_files: 3, allowed_kinds: ['image'] },
		});
	});

	it('sends an empty body without options', async () => {
		const { ctx, fluxRequests } = context(params, [{ statusCode: 201, body: LINK }]);
		await node.execute.call(ctx);
		expect(fluxRequests[0].body).toEqual({});
	});

	it.each([[['document', 'pdf']], [['Image']], ['images'], [{ kind: 'image' }]])(
		'refuses the allowed kinds %j before calling FoxNose',
		async (allowedKinds) => {
			const { ctx, fluxRequests } = context({ ...params, linkOptions: { allowedKinds } }, []);
			await expect(node.execute.call(ctx)).rejects.toThrow('Allowed File Kinds');
			expect(fluxRequests).toHaveLength(0);
		},
	);

	it('takes allowed kinds from an expression as text', async () => {
		const { ctx, fluxRequests } = context(
			{ ...params, linkOptions: { allowedKinds: 'document, image' } },
			[{ statusCode: 201, body: LINK }],
		);
		await node.execute.call(ctx);
		expect(fluxRequests[0].body).toEqual({ allowed_kinds: ['document', 'image'] });
	});

	it('refuses a bad max files before calling FoxNose', async () => {
		const { ctx, fluxRequests } = context({ ...params, linkOptions: { maxFiles: 0 } }, []);
		await expect(node.execute.call(ctx)).rejects.toThrow('Max Files');
		expect(fluxRequests).toHaveLength(0);
	});

	it('explains a collection that is not owned by a parent record', async () => {
		const { ctx } = context(params, [
			{
				statusCode: 422,
				body: {
					error_code: 'collection_not_strict',
					message: 'Upload links need a files collection owned by a parent record.',
				},
			},
		]);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'Upload links need a files collection owned by a parent record.',
		);
	});
});
