import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

import { readCredentials } from './auth';
import type { FluxErrorBody } from './helpers';
import { mapFluxError, parseRetryAfter } from './helpers';

export const CREDENTIAL_NAME = 'foxNoseFluxApi';

/** Waits longer than this are not slept through; the error says when to retry. */
const MAX_RETRY_WAIT_SECONDS = 30;
const MAX_RETRIES = 2;

type Context = IExecuteFunctions | ILoadOptionsFunctions;

export interface FluxRequest {
	method: IHttpRequestMethods;
	/** The path below the base URL, starting with `/<api prefix>/`. */
	path: string;
	qs?: IDataObject;
	body?: IDataObject;
	headers?: IDataObject;
	itemIndex?: number;
	/** `false` sends the request once, without the waits for `Retry-After`. */
	retry?: boolean;
	/** Milliseconds before the request is abandoned. */
	timeoutMs?: number;
}

export async function getConnection(context: Context) {
	return readCredentials(await context.getCredentials(CREDENTIAL_NAME));
}

interface FullResponse {
	statusCode: number;
	headers: IDataObject;
	body: unknown;
}

function parseBody(body: unknown): unknown {
	if (typeof body !== 'string') return body;
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
}

/**
 * Sends one request to Flux with the credential's authentication.
 *
 * A `429`, or a `503` on a read, with a `Retry-After` of at most 30 seconds is
 * retried up to twice after the wait. A write that failed with `503` is not
 * retried, because its outcome is not known.
 */
export async function fluxRequest(context: Context, request: FluxRequest): Promise<IDataObject> {
	const connection = await getConnection(context);
	const options: IHttpRequestOptions = {
		method: request.method,
		url: `${connection.baseUrl}${request.path}`,
		qs: request.qs,
		arrayFormat: 'repeat',
		headers: { Accept: 'application/json', ...(request.headers ?? {}) },
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	if (request.timeoutMs !== undefined) options.timeout = request.timeoutMs;
	if (request.body !== undefined) {
		options.body = request.body;
		(options.headers as IDataObject)['Content-Type'] = 'application/json';
	}
	const isRead = request.method === 'GET' || request.path.endsWith('/_search');

	for (let attempt = 0; ; attempt++) {
		const response = (await context.helpers.httpRequestWithAuthentication.call(
			context,
			CREDENTIAL_NAME,
			options,
		)) as FullResponse;
		const status = response.statusCode;
		const body = parseBody(response.body);
		if (status >= 200 && status < 300) {
			return (body ?? {}) as IDataObject;
		}

		const retryAfter = parseRetryAfter(
			response.headers?.['retry-after'] ?? response.headers?.['Retry-After'],
		);
		const retryable = status === 429 || (status === 503 && isRead);
		if (
			retryable &&
			request.retry !== false &&
			retryAfter !== undefined &&
			retryAfter <= MAX_RETRY_WAIT_SECONDS &&
			attempt < MAX_RETRIES
		) {
			await sleep(Math.max(retryAfter, 1) * 1000);
			continue;
		}

		const errorBody: FluxErrorBody =
			body !== null && typeof body === 'object'
				? (body as FluxErrorBody)
				: { message: String(body ?? '') };
		const mapped = mapFluxError(status, errorBody, retryAfter);
		throw new NodeApiError(context.getNode(), (errorBody ?? {}) as JsonObject, {
			message: mapped.message,
			description: mapped.description,
			httpCode: String(status),
			itemIndex: request.itemIndex,
		});
	}
}
