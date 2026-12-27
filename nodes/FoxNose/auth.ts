import { createHash, createPrivateKey, sign } from 'node:crypto';
import type {
	ICredentialDataDecryptedObject,
	IDataObject,
	IHttpRequestOptions,
} from 'n8n-workflow';

export type FluxAuthMethod = 'simple' | 'bearer' | 'secure';

export interface FluxCredentials {
	baseUrl: string;
	apiPrefix: string;
	authentication: FluxAuthMethod;
	publicKey?: string;
	privateKey?: string;
	bearerToken?: string;
}

/** Reads the credential values into a typed object, trimming stray whitespace. */
export function readCredentials(credentials: ICredentialDataDecryptedObject): FluxCredentials {
	const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
	const method = text(credentials.authentication) || 'simple';
	return {
		baseUrl: normalizeBaseUrl(text(credentials.baseUrl)),
		apiPrefix: normalizeApiPrefix(text(credentials.apiPrefix)),
		authentication: (['simple', 'bearer', 'secure'].includes(method)
			? method
			: 'simple') as FluxAuthMethod,
		publicKey: text(credentials.publicKey),
		privateKey: text(credentials.privateKey),
		bearerToken: text(credentials.bearerToken),
	};
}

/** `https://abc123.fxns.io/` -> `https://abc123.fxns.io` */
export function normalizeBaseUrl(baseUrl: string): string {
	return baseUrl.trim().replace(/\/+$/, '');
}

/** `/blog/` -> `blog` */
export function normalizeApiPrefix(apiPrefix: string): string {
	return apiPrefix.trim().replace(/^\/+|\/+$/g, '');
}

/** The `Date` value Secure authentication signs: ISO 8601 UTC without milliseconds. */
export function secureTimestamp(now: Date = new Date()): string {
	return now.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** The string Secure authentication signs: `<path>|<sha256(body) hex>|<timestamp>`. */
export function secureDataToSign(path: string, body: string, timestamp: string): string {
	const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
	return `${path}|${bodyHash}|${timestamp}`;
}

/** Signs with the Base64 DER private key (PKCS#8, or SEC1 as a fallback); Base64 DER ECDSA signature. */
export function secureSignature(dataToSign: string, privateKeyBase64: string): string {
	const der = Buffer.from(privateKeyBase64, 'base64');
	let key;
	try {
		key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
	} catch {
		key = createPrivateKey({ key: der, format: 'der', type: 'sec1' });
	}
	return sign('sha256', Buffer.from(dataToSign, 'utf8'), key).toString('base64');
}

/** The full URL a request goes to, joining `baseURL` and `url` the way the HTTP client does. */
export function resolveRequestUrl(options: Pick<IHttpRequestOptions, 'url' | 'baseURL'>): URL {
	const url = options.url ?? '';
	if (/^https?:\/\//i.test(url) || !options.baseURL) {
		return new URL(url);
	}
	return new URL(`${options.baseURL.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`);
}

function isPlainBody(body: unknown): body is IDataObject | unknown[] {
	if (body === null || typeof body !== 'object') return false;
	if (Buffer.isBuffer(body)) return false;
	if (body instanceof URLSearchParams) return false;
	if (typeof FormData !== 'undefined' && body instanceof FormData) return false;
	return true;
}

/**
 * Adds the `Authorization` header (and `Date` for Secure) to a request.
 *
 * For Secure, the body is serialized here and sent as that exact string, so the
 * bytes the server hashes are the bytes that were signed.
 */
export async function authenticateFluxRequest(
	rawCredentials: ICredentialDataDecryptedObject,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const credentials = readCredentials(rawCredentials);
	const headers: IDataObject = { ...(requestOptions.headers ?? {}) };

	if (credentials.authentication === 'bearer') {
		headers.Authorization = `Bearer ${credentials.bearerToken}`;
		return { ...requestOptions, headers };
	}

	if (credentials.authentication === 'simple') {
		headers.Authorization = `Simple ${credentials.publicKey}:${credentials.privateKey}`;
		return { ...requestOptions, headers };
	}

	let body = requestOptions.body;
	let serialized = '';
	if (typeof body === 'string') {
		serialized = body;
	} else if (isPlainBody(body)) {
		serialized = JSON.stringify(body);
		body = serialized;
		if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) {
			headers['Content-Type'] = 'application/json';
		}
	} else if (body !== undefined && body !== null) {
		throw new Error('Secure authentication can only sign JSON or text request bodies');
	}

	const timestamp = secureTimestamp();
	const path = resolveRequestUrl(requestOptions).pathname;
	const signature = secureSignature(
		secureDataToSign(path, serialized, timestamp),
		credentials.privateKey ?? '',
	);
	headers.Authorization = `Secure ${credentials.publicKey}:${signature}`;
	headers.Date = timestamp;
	return { ...requestOptions, headers, body };
}
