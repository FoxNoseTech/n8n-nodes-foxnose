import { describe, expect, it } from 'vitest';

import {
	MAX_WAIT_SECONDS,
	buildUploadBody,
	hasState,
	isSettled,
	linkKinds,
	readUploadGrant,
	safeFileName,
	safeMimeType,
	uploadErrorText,
	uploadedFileId,
	waitSeconds,
} from '../nodes/FoxNose/uploads';

const GRANT = {
	publicKey: 'pub',
	uploadBaseUrl: 'https://upload.foxnose.net/',
	authToken: 'tok',
	tokenExpire: 1900000000,
	store: 'auto',
	metadata: { nonce: 'n1', project: 'p1', env: 'e1' },
	upload_id: 'up_eu1_abc',
	status_token: 'secret-status-token',
	rotation: 1,
};

describe('readUploadGrant', () => {
	it('reads the fields the upload needs and nothing else', () => {
		expect(readUploadGrant(GRANT)).toEqual({
			uploadId: 'up_eu1_abc',
			origin: 'https://upload.foxnose.net',
			publicKey: 'pub',
			authToken: 'tok',
			store: 'auto',
			metadata: { nonce: 'n1', project: 'p1', env: 'e1' },
		});
	});

	it('keeps a path on the upload origin', () => {
		const grant = readUploadGrant({ ...GRANT, uploadBaseUrl: 'https://u2.foxnose.net/up/' });
		expect(typeof grant !== 'string' && grant.origin).toBe('https://u2.foxnose.net/up');
		const apex = readUploadGrant({ ...GRANT, uploadBaseUrl: 'https://FOXNOSE.net' });
		expect(typeof apex !== 'string' && apex.origin).toBe('https://foxnose.net');
	});

	it.each([
		['http://upload.foxnose.net'],
		['https://user:pw@upload.foxnose.net'],
		['not a url'],
		['ftp://upload.foxnose.net'],
		['https://upload.example.net'],
		['https://upload.foxnose.net.example.net'],
		['https://evilfoxnose.net'],
		['https://upload.foxnose.net:8443'],
		['https://127.0.0.1'],
		['https://[::1]'],
		['https://localhost'],
		['https://10.0.0.5/base'],
	])('refuses the upload origin %s', (uploadBaseUrl) => {
		expect(readUploadGrant({ ...GRANT, uploadBaseUrl })).toBe(
			'FoxNose returned an upload address this node cannot use',
		);
	});

	it('refuses a grant without an origin, token or id', () => {
		expect(readUploadGrant({ ...GRANT, uploadBaseUrl: undefined })).toBe(
			'FoxNose did not say where to upload the file',
		);
		for (const field of ['authToken', 'publicKey', 'upload_id']) {
			expect(typeof readUploadGrant({ ...GRANT, [field]: '' })).toBe('string');
		}
	});

	it('drops metadata that is not a plain string field', () => {
		const grant = readUploadGrant({
			...GRANT,
			metadata: { nonce: 'n1', 'bad]key': 'x', number: 5 } as never,
		});
		expect(typeof grant !== 'string' && grant.metadata).toEqual({ nonce: 'n1' });
	});
});

describe('buildUploadBody', () => {
	it('sends the grant fields and the file in one multipart body', () => {
		const grant = readUploadGrant(GRANT);
		if (typeof grant === 'string') throw new Error(grant);
		const body = buildUploadBody(
			grant,
			{ name: 'invoice.pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-1.4') },
			'BOUNDARY',
		).toString('utf8');
		expect(body).toContain('name="UPLOADCARE_PUB_KEY"\r\n\r\npub\r\n');
		expect(body).toContain('name="UPLOADCARE_STORE"\r\n\r\nauto\r\n');
		expect(body).toContain('name="metadata[nonce]"\r\n\r\nn1\r\n');
		expect(body).toContain(
			'name="file"; filename="invoice.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\r\n',
		);
		expect(body.endsWith('--BOUNDARY--\r\n')).toBe(true);
		// the grant's token travels in the Authorization header, never in the body
		expect(body).not.toContain('tok');
		expect(body).not.toContain('secret-status-token');
	});

	it('keeps binary content byte for byte', () => {
		const grant = readUploadGrant(GRANT);
		if (typeof grant === 'string') throw new Error(grant);
		const data = Buffer.from([0, 255, 13, 10, 128]);
		const body = buildUploadBody(grant, { name: 'a.bin', mimeType: 'x/y', data }, 'B');
		expect(body.includes(data)).toBe(true);
	});
});

describe('safe header values', () => {
	it('cleans file names', () => {
		expect(safeFileName('a"b\r\nc.pdf')).toBe('a_b__c.pdf');
		expect(safeFileName('rapport été.pdf')).toBe('rapport _t_.pdf');
		expect(safeFileName('')).toBe('file');
		expect(safeFileName(undefined)).toBe('file');
		expect(safeFileName('x'.repeat(300))).toHaveLength(255);
	});

	it('falls back to a generic MIME type', () => {
		expect(safeMimeType('image/png')).toBe('image/png');
		expect(safeMimeType('text/plain\r\nX: y')).toBe('application/octet-stream');
		expect(safeMimeType(undefined)).toBe('application/octet-stream');
	});
});

describe('upload responses', () => {
	it('reads the stored file id', () => {
		expect(uploadedFileId({ file: 'f-1' })).toBe('f-1');
		expect(uploadedFileId('{"file":"f-2"}')).toBe('f-2');
		expect(uploadedFileId({})).toBeUndefined();
		expect(uploadedFileId('oops')).toBeUndefined();
	});

	it('reads the error message', () => {
		expect(uploadErrorText({ error: { content: 'File is too large.', status_code: 400 } })).toBe(
			'File is too large.',
		);
		expect(uploadErrorText('{"error":"Forbidden"}')).toBe('Forbidden');
		expect(uploadErrorText('plain text')).toBe('plain text');
		expect(uploadErrorText({})).toBeUndefined();
	});
});

describe('waiting', () => {
	it('caps the wait', () => {
		expect(waitSeconds(undefined)).toBe(0);
		expect(waitSeconds(-5)).toBe(0);
		expect(waitSeconds(12.7)).toBe(12);
		expect(waitSeconds(600)).toBe(MAX_WAIT_SECONDS);
		expect(waitSeconds('20')).toBe(20);
		expect(waitSeconds(' 7.9 ')).toBe(7);
		expect(waitSeconds('')).toBe(0);
		expect(waitSeconds('soon')).toBe(0);
	});

	it('settles on a final state, and on a state it does not know yet', () => {
		expect(isSettled({ state: 'processing' })).toBe(false);
		for (const state of ['ready', 'pending_review', 'rejected', 'done', 'archived']) {
			expect(isSettled({ state })).toBe(true);
		}
	});

	it('does not treat a status without a state as final', () => {
		for (const status of [{}, { state: '' }, { state: 3 }, { state: null }]) {
			expect(hasState(status)).toBe(false);
			expect(isSettled(status)).toBe(false);
		}
		expect(hasState({ state: 'ready' })).toBe(true);
	});
});

describe('linkKinds', () => {
	it('keeps known kinds once each', () => {
		expect(linkKinds(['image', 'document', 'image'])).toEqual(['image', 'document']);
		expect(linkKinds('document , image')).toEqual(['document', 'image']);
		expect(linkKinds(undefined)).toEqual([]);
		expect(linkKinds([])).toEqual([]);
		expect(linkKinds('')).toEqual([]);
	});

	it('refuses an unknown kind instead of dropping it', () => {
		expect(linkKinds(['document', 'pdf'])).toBe(
			'Allowed File Kinds can only be image or document, not "pdf"',
		);
		expect(linkKinds([1])).toMatch(/not "1"/);
		expect(linkKinds({ a: 1 })).toBe('Allowed File Kinds must be a list of kinds');
	});
});
