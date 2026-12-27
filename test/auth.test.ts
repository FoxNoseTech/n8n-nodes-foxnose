import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
	authenticateFluxRequest,
	normalizeApiPrefix,
	normalizeBaseUrl,
	resolveRequestUrl,
	secureDataToSign,
	secureSignature,
	secureTimestamp,
} from '../nodes/FoxNose/auth';

function keyPair() {
	const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const privateDer = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
	return { privateDer, publicKey };
}

describe('credential values', () => {
	it('normalizes the base URL and API prefix', () => {
		expect(normalizeBaseUrl(' https://abc.fxns.io/ ')).toBe('https://abc.fxns.io');
		expect(normalizeApiPrefix('/blog/')).toBe('blog');
	});

	it('formats the Secure timestamp without milliseconds', () => {
		expect(secureTimestamp(new Date('2025-01-12T08:15:30.123Z'))).toBe('2025-01-12T08:15:30Z');
	});

	it('joins baseURL and url like the HTTP client', () => {
		expect(
			resolveRequestUrl({ baseURL: 'https://a.fxns.io/', url: '/blog/_router' }).pathname,
		).toBe('/blog/_router');
		expect(resolveRequestUrl({ url: 'https://a.fxns.io/blog/x?limit=5' }).pathname).toBe('/blog/x');
	});
});

describe('Secure signing', () => {
	it('signs path, body hash and timestamp so the public key verifies it', () => {
		const { privateDer, publicKey } = keyPair();
		const data = secureDataToSign('/blog/articles/_search', '{"a":1}', '2025-01-12T08:15:30Z');
		const bodyHash = createHash('sha256').update('{"a":1}').digest('hex');
		expect(data).toBe(`/blog/articles/_search|${bodyHash}|2025-01-12T08:15:30Z`);
		const signature = secureSignature(data, privateDer);
		expect(verify('sha256', Buffer.from(data), publicKey, Buffer.from(signature, 'base64'))).toBe(
			true,
		);
	});

	it('hashes the empty string when there is no body', () => {
		expect(secureDataToSign('/blog/_router', '', 't')).toBe(
			'/blog/_router|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|t',
		);
	});

	it('sends the exact JSON it signed, with Date and Authorization', async () => {
		const { privateDer, publicKey } = keyPair();
		const options = await authenticateFluxRequest(
			{
				baseUrl: 'https://a.fxns.io',
				apiPrefix: 'blog',
				authentication: 'secure',
				publicKey: 'PUB',
				privateKey: privateDer,
			},
			{
				method: 'POST',
				url: 'https://a.fxns.io/blog/articles/_search',
				qs: { limit: 5 },
				body: { search_mode: 'text', find_text: { query: 'x' } },
				headers: { Accept: 'application/json' },
			},
		);
		const headers = options.headers as Record<string, string>;
		expect(typeof options.body).toBe('string');
		expect(headers['Content-Type']).toBe('application/json');
		expect(headers.Date).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
		const [scheme, credentials] = headers.Authorization.split(' ');
		expect(scheme).toBe('Secure');
		const [pub, signature] = credentials.split(':');
		expect(pub).toBe('PUB');
		const signed = secureDataToSign('/blog/articles/_search', options.body as string, headers.Date);
		expect(verify('sha256', Buffer.from(signed), publicKey, Buffer.from(signature, 'base64'))).toBe(
			true,
		);
	});
});

describe('Simple and Bearer', () => {
	it('sends the key pair for Simple', async () => {
		const options = await authenticateFluxRequest(
			{ authentication: 'simple', publicKey: 'P', privateKey: 'S', baseUrl: '', apiPrefix: '' },
			{ url: 'https://a.fxns.io/blog/x' },
		);
		expect((options.headers as Record<string, string>).Authorization).toBe('Simple P:S');
	});

	it('sends the token for Bearer', async () => {
		const options = await authenticateFluxRequest(
			{ authentication: 'bearer', bearerToken: ' fxk_abc ', baseUrl: '', apiPrefix: '' },
			{ url: 'https://a.fxns.io/blog/x', body: { a: 1 } },
		);
		expect((options.headers as Record<string, string>).Authorization).toBe('Bearer fxk_abc');
		expect(options.body).toEqual({ a: 1 });
	});
});
